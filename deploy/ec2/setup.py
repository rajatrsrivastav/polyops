"""Bootstrap a fresh PolyOps demo from the operator's Mac. No Git writes."""
import getpass
import hashlib
import io
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
ZONE = "rajatsrivastav.dev"
HOST = "polyops-api." + ZONE
URL = "https://" + HOST
REPO = "rajatrsrivastav/polyops"
STACK = "polyops-demo-mumbai"
SECRET = "polyops/demo-mumbai/runtime"
REGION = "ap-south-1"


def run(args, data=None):
    result = subprocess.run(args, input=data, capture_output=True, cwd=ROOT)
    if result.returncode:
        # Never relay CLI debug output or the readiness response body.
        raise RuntimeError("Command failed: " + " ".join(args[:3]))
    return result.stdout.decode().strip()


def aws(*args, data=None):
    output = run(["aws", *args, "--profile", "personal", "--region", REGION,
                  "--no-cli-pager", "--output", "json"], data)
    return json.loads(output) if output else {}


def cloudflare(token, path, method="GET", body=None):
    request = urllib.request.Request(
        "https://api.cloudflare.com/client/v4/" + path, method=method,
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(request, timeout=30) as response:
        result = json.load(response)
    if not result["success"]:
        raise RuntimeError("Cloudflare rejected " + method + " " + path.split("/")[0])
    return result["result"]


def validate_database(value):
    url = urllib.parse.urlsplit(value)
    if (url.scheme not in ("postgres", "postgresql") or not url.hostname
            or not url.hostname.endswith(".neon.tech") or not url.password
            or url.path in ("", "/") or url.fragment
            or urllib.parse.parse_qs(url.query).get("sslmode") not in (["require"], ["verify-full"])):
        raise RuntimeError("Expected a fresh Neon PostgreSQL connection string with TLS")
    return url.hostname


def source():
    server = ROOT / "server"
    paths = [server / name for name in ("Dockerfile", "package.json", "package-lock.json",
                                        "tsconfig.json", "tsconfig.build.json")]
    paths.extend(sorted((server / "src").rglob("*.ts")))
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for path in paths:
            if not path.is_file() or path.resolve() != path or path.name.startswith("."):
                raise RuntimeError("Unexpected source path")
            archive.add(path, arcname=str(path.relative_to(server)), recursive=False)
    return buffer.getvalue()


def wait_for_command(host, command):
    for _ in range(150):
        time.sleep(5)
        result = aws("ssm", "list-command-invocations", "--command-id", command,
                     "--instance-id", host)["CommandInvocations"]
        if not result or result[0]["Status"] in ("Pending", "InProgress", "Delayed"):
            continue
        if result[0]["Status"] != "Success":
            raise RuntimeError("Check SSM command " + command)
        return
    raise RuntimeError("Timed out waiting for " + command)


def launch(outputs, archive):
    host = outputs["Instance"]
    for _ in range(90):
        agents = aws("ssm", "describe-instance-information", "--filters",
                     "Key=InstanceIds,Values=" + host)["InstanceInformationList"]
        if agents and agents[0]["PingStatus"] == "Online":
            break
        time.sleep(5)
    else:
        raise RuntimeError("EC2 has not registered with Systems Manager")
    digest = hashlib.sha256(archive).hexdigest()
    obj = "s3://" + outputs["Bucket"] + "/source/" + digest + ".tar.gz"
    run(["aws", "s3", "cp", "-", obj, "--region", REGION, "--profile", "personal",
         "--sse", "AES256", "--only-show-errors"], archive)
    params = {"digest": ["source:" + digest], "revision": [digest[:40]]}
    command = aws("ssm", "send-command", "--document-name", outputs["Document"],
                  "--instance-ids", host, "--parameters", json.dumps(params))["Command"]["CommandId"]
    print("Waiting for Docker build and local readiness. SSM command", command)
    wait_for_command(host, command)
    aws("s3api", "delete-object", "--bucket", outputs["Bucket"], "--key", "source/" + digest + ".tar.gz")


def verify():
    for endpoint in ("health", "ready"):
        for _ in range(36):
            try:
                with urllib.request.urlopen(URL + "/" + endpoint, timeout=8) as response:
                    if response.geturl() == URL + "/" + endpoint and json.load(response).get("ok") is True:
                        print("Verified", URL + "/" + endpoint)
                        break
            except (OSError, ValueError):
                print("Waiting for HTTPS and DNS:", endpoint)
            time.sleep(5)
        else:
            raise RuntimeError("Public verification failed for " + endpoint)


def configure_ci(outputs):
    values = {"AWS_ROLE": "PublisherArn", "INSTANCE": "Instance", "ECR": "Repository",
              "DOCUMENT": "Document"}
    for variable, key in values.items():
        run(["gh", "variable", "set", "POLYOPS_" + variable, "--repo", REPO, "--body", outputs[key]])
    run(["gh", "variable", "set", "POLYOPS_EC2_ENABLED", "--repo", REPO, "--body", "true"])


def main():
    if not sys.stdin.isatty():
        raise RuntimeError("Use an interactive terminal")
    try:
        identity = aws("sts", "get-caller-identity")
    except RuntimeError:
        subprocess.run(["aws", "login", "--profile", "personal", "--region", REGION], check=True)
        identity = aws("sts", "get-caller-identity")
    account = identity["Account"]
    repo = json.loads(run(["gh", "api", "repos/" + REPO]))
    if repo["full_name"] != REPO or repo["default_branch"] != "main" or not repo["permissions"]["admin"]:
        raise RuntimeError("Check the PolyOps repository, main branch and GitHub admin access")
    template = "file://deploy/ec2/stack.yml"
    aws("cloudformation", "validate-template", "--template-body", template)
    github_id = f"repo:rajatrsrivastav@{repo['owner']['id']}/polyops@{repo['id']}:ref:refs/heads/main"
    provider = "arn:aws:iam::" + account + ":oidc-provider/token.actions.githubusercontent.com"
    providers = aws("iam", "list-open-id-connect-providers")["OpenIDConnectProviderList"]
    existing = any(item["Arn"] == provider for item in providers)
    if existing and "sts.amazonaws.com" not in aws("iam", "get-open-id-connect-provider",
                                                  "--open-id-connect-provider-arn", provider)["ClientIDList"]:
        raise RuntimeError("Existing GitHub OIDC provider does not allow AWS STS")
    stacks = aws("cloudformation", "list-stacks")["StackSummaries"]
    current = next((item for item in stacks if item["StackName"] == STACK
                    and item["StackStatus"] != "DELETE_COMPLETE"), None)
    create_provider = "no" if existing else "yes"
    if current:
        stack = aws("cloudformation", "describe-stacks", "--stack-name", STACK)["Stacks"][0]
        params = {item["ParameterKey"]: item["ParameterValue"] for item in stack["Parameters"]}
        if params.get("GithubSubject") != github_id:
            raise RuntimeError("Existing stack does not match this repository")
        create_provider = params["CreateProvider"]
    archive = source()
    token = getpass.getpass("Scoped Cloudflare API token (hidden): ")
    zones = cloudflare(token, "zones?name=" + ZONE + "&status=active")
    if len(zones) != 1 or zones[0]["name"] != ZONE:
        raise RuntimeError("Expected one active Cloudflare zone")
    zone = zones[0]
    dns = "zones/" + zone["id"] + "/dns_records"
    tunnels = "accounts/" + zone["account"]["id"] + "/cfd_tunnel"
    records = cloudflare(token, dns + "?name=" + HOST)
    match = cloudflare(token, tunnels + "?is_deleted=false&name=" + STACK)
    matches = [t for t in match if t["name"] == STACK]
    secrets_list = aws("secretsmanager", "list-secrets", "--filters", "Key=name,Values=" + SECRET)
    stored = next((s for s in secrets_list["SecretList"] if s["Name"] == SECRET), None)
    if current and (not stored or stored["ARN"] != params["SecretArn"]):
        raise RuntimeError("Existing stack configuration does not match the demo secret")
    if stored:
        tags = {tag["Key"]: tag["Value"] for tag in stored.get("Tags", [])}
        if len(matches) != 1 or tags.get("PolyOpsTunnel") != matches[0]["id"]:
            raise RuntimeError("Existing secret or tunnel does not match. No changes made.")
        target = matches[0]["id"] + ".cfargotunnel.com"
        if records and (len(records) != 1 or records[0]["type"] != "CNAME"
                        or records[0]["content"] != target or not records[0]["proxied"]):
            raise RuntimeError("Existing DNS record is unrelated. No changes made.")
        print("Reusing this deployment's stored configuration. No database reset.")
    else:
        if records or matches:
            raise RuntimeError("DNS name or tunnel already exists. Inspect it before continuing.")
        database = getpass.getpass("Fresh, separate Neon demo URL (hidden): ")
        print("Check that this is the disposable Neon endpoint:", validate_database(database))
    print("AWS account", account, REGION, "t3.small, 20 GiB, public IPv4, no inbound ports")
    print("Target", URL, "GitHub", REPO, "main. AWS costs apply.")
    if input("Type the AWS account ID to deploy this local server and enable releases: ").strip() != account:
        raise RuntimeError("Cancelled before provisioning")
    if not stored:
        tunnel = cloudflare(token, tunnels, "POST", {"name": STACK, "config_src": "cloudflare"})
        target = tunnel["id"] + ".cfargotunnel.com"
        data = {"DATABASE_URL": database, "BETTER_AUTH_SECRET": secrets.token_urlsafe(48),
                "CORS_ORIGINS": URL + ",https://" + ZONE, "TUNNEL_TOKEN": tunnel["token"]}
        stored = aws("secretsmanager", "create-secret", "--name", SECRET, "--tags",
                     "Key=PolyOpsTunnel,Value=" + tunnel["id"], "--secret-string", "file:///dev/stdin",
                     data=json.dumps(data).encode())
    tunnel_id = target.split(".")[0]
    if not records:
        cloudflare(token, tunnels + "/" + tunnel_id + "/configurations", "PUT", {"config": {
            "ingress": [{"hostname": HOST, "service": "http://127.0.0.1:3000"},
                        {"service": "http_status:404"}]}})
    print("Provisioning", STACK)
    subprocess.run(["aws", "cloudformation", "deploy", "--profile", "personal", "--region", REGION,
                    "--stack-name", STACK, "--template-file", "deploy/ec2/stack.yml",
                    "--capabilities", "CAPABILITY_IAM", "--no-fail-on-empty-changeset",
                    "--parameter-overrides", "SecretArn=" + stored["ARN"], "GithubSubject=" + github_id,
                    "CreateProvider=" + create_provider], cwd=ROOT, check=True)
    stack = aws("cloudformation", "describe-stacks", "--stack-name", STACK)["Stacks"][0]
    outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
    launch(outputs, archive)
    if not records:
        if cloudflare(token, dns + "?name=" + HOST):
            raise RuntimeError("DNS changed during setup, refusing to overwrite")
        cloudflare(token, dns, "POST", {"name": HOST, "type": "CNAME", "content": target, "proxied": True})
    verify()
    configure_ci(outputs)
    print("API verified:", URL, "CI variables set. The workflow must be published to main.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print("Setup stopped:", str(error) if isinstance(error, RuntimeError) else type(error).__name__,
              file=sys.stderr)
        sys.exit(1)
