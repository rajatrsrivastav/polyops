# PolyOps demo API on EC2

The target is https://polyops-api.rajatsrivastav.dev in Mumbai. A successful setup prints both public probe results. The URL is only usable after provisioning.

## First deployment

Run from the repository root on a trusted Mac with Python 3.10+, AWS CLI v2 and GitHub CLI. Use the AWS personal profile and a GitHub account with admin rights to rajatrsrivastav/polyops. Verify the intended AWS account, GitHub workflow and local server source before proceeding. The setup deploys local backend changes, including uncommitted TypeScript, independently of Git.

1. Create an empty, separate PostgreSQL database in Neon. Copy its TLS connection string. The script checks the Neon hostname and TLS parameter but cannot tell whether a database is disposable. The app applies its schema on startup. There is no seed, reset or live data import.
2. Prepare a scoped Cloudflare API token for the account that owns rajatsrivastav.dev. Grant Zone Read, DNS Edit for that zone and Cloudflare Tunnel Edit for the account. Use a short validity period. Only enter credentials in the hidden terminal prompts. No Cloudflare management token is persisted by the setup.
3. Authenticate and run the installer. It asks for the AWS account ID before creating billable services.

```sh
aws login --profile personal --region ap-south-1
gh auth status
python3 -B deploy/ec2/setup.py
```

The AWS principal needs permission to create and manage the resources in stack.yml, pass the instance role, use CloudFormation and Systems Manager, and manage the deployment secret and temporary S3 object. AWS charges apply for the t3.small host, public IPv4, 20 GiB gp3 disk, ECR, Secrets Manager, S3 and traffic. No NAT gateway, load balancer or RDS instance is used.

The setup creates a dedicated VPC and host with no inbound security group rules. Cloudflare Tunnel connects outbound and routes the API hostname to loopback port 3000. Do not enable caching of authenticated responses. Configure HTTPS redirects for this hostname if your zone does not already enforce HTTPS. The backend secret is polyops/demo-mumbai/runtime in AWS Secrets Manager. It contains DATABASE_URL, BETTER_AUTH_SECRET, CORS_ORIGINS and the tunnel token. Gemini is optional. Configure GEMINI_API_KEY and GEMINI_MODEL there to enable it on a subsequent release. Treat host administration and workflow changes as privileged access.

The first release sends an allowlisted source archive to a private bucket and builds on EC2. Setup removes the archive after success. A one-day expiration rule handles failures. If setup fails after resource creation, check CloudFormation events, Systems Manager commands and the tunnel before retrying. A tunnel created without a matching secret requires manual review. The installer refuses unrelated DNS or secret records. Retrying with an existing deployment redeploys the current local source.

## Continuous delivery

The setup writes POLYOPS_AWS_ROLE, POLYOPS_INSTANCE, POLYOPS_ECR, POLYOPS_DOCUMENT and POLYOPS_EC2_ENABLED as GitHub repository variables after public verification. Publish the reviewed workflow and deploy/ec2 files to main yourself. Confirm the remote repository first. Protect main and require review for workflow changes. No AWS access keys go into GitHub.

Main pushes to rajatrsrivastav/polyops run the existing checks before assuming the AWS role via OIDC. A successful build pushes an immutable image to ECR. SSM pulls its digest, restarts the API and checks local readiness. Expect brief downtime. Local readiness failure restores the prior container when available. Database schema changes are not rolled back. Public probe failure fails the job and requires investigation. Disable POLYOPS_EC2_ENABLED to pause future releases. Changes to the infrastructure template require a separate stack update.

## Verify

```sh
curl -fsS https://polyops-api.rajatsrivastav.dev/health
curl -fsS https://polyops-api.rajatsrivastav.dev/ready
```

Both should return JSON with ok true. Provision synthetic accounts separately before testing login. Set EXPO_PUBLIC_API_URL to the verified HTTPS origin before starting Expo or building a new APK. Existing APKs keep their original backend configuration.

## Stop costs

Disabling releases leaves AWS resources running. When retiring the demo, review the stack, protect any wanted data, disable releases, and remove the dedicated Cloudflare record and tunnel. Delete the CloudFormation stack after its temporary bucket is empty. Review retained ECR images, the standalone runtime secret and the Neon database separately. An IAM OIDC provider can be shared by other projects and is retained. Do not delete shared resources.
