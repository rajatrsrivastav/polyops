import io
import json
import tarfile
import unittest
from unittest.mock import patch

import setup as app


class DeploymentTests(unittest.TestCase):
    def test_bundle_excludes_local_configuration_and_tests(self):
        with tarfile.open(fileobj=io.BytesIO(app.source()), mode="r:gz") as archive:
            names = archive.getnames()
        self.assertIn("src/index.ts", names)
        self.assertIn("Dockerfile", names)
        self.assertTrue(all(path in ("Dockerfile", "package.json", "package-lock.json", "tsconfig.json",
                                    "tsconfig.build.json") or (path.startswith("src/") and path.endswith(".ts"))
                            for path in names))

    def test_only_accept_neon_with_tls(self):
        for value in ("", "postgres://localhost/test", "postgres://example.net/db?sslmode=require",
                      "postgres://example.neon.tech/db?sslmode=disable"):
            with self.assertRaises(RuntimeError):
                app.validate_database(value)

    def test_failed_ssm_command_cannot_pass(self):
        with patch.object(app.time, "sleep"), patch.object(app, "aws", return_value={
                "CommandInvocations": [{"Status": "Failed"}]}):
            with self.assertRaises(RuntimeError):
                app.wait_for_command("instance", "command")

    def test_provisioning_order_and_dns_guard(self):
        for occupied in (True, False):
            with self.subTest(occupied=occupied):
                self.exercise(occupied)

    def exercise(self, occupied):
        calls = []
        def aws(service, action, *args, **kwargs):
            results = {
                "get-caller-identity": {"Account": "demo"},
                "validate-template": {},
                "list-open-id-connect-providers": {"OpenIDConnectProviderList": []},
                "list-stacks": {"StackSummaries": []},
                "list-secrets": {"SecretList": []},
                "create-secret": {"ARN": "mock-arn"},
                "describe-stacks": {"Stacks": [{"Outputs": []}]},
            }
            if action == "create-secret":
                calls.append("secret")
            return results[action]

        def cf(token, path, method="GET", body=None):
            if path.startswith("zones?"):
                return [{"name": app.ZONE, "account": {"id": "account"}, "id": "zone"}]
            if method == "GET":
                return [{"name": app.HOST}] if occupied and "dns_records" in path else []
            if "dns_records" in path:
                self.assertEqual(body["name"], app.HOST)
                self.assertTrue(body["proxied"])
                calls.append("dns")
            elif method == "POST":
                calls.append("tunnel")
                return {"id": "id", "token": "mock"}
            else:
                calls.append("route")
            return {}

        repo = {"full_name": app.REPO, "default_branch": "main", "permissions": {"admin": True},
                "owner": {"id": 1}, "id": 2}
        with (patch.object(app.sys.stdin, "isatty", return_value=True),
              patch.object(app, "aws", side_effect=aws),
              patch.object(app, "run", return_value=json.dumps(repo)),
              patch.object(app, "cloudflare", side_effect=cf),
              patch.object(app.getpass, "getpass", return_value="mock"),
              patch.object(app, "validate_database", return_value="mock.neon.tech"),
              patch("builtins.input", return_value="demo"),
              patch.object(app.subprocess, "run", side_effect=lambda *a, **kw: calls.append("stack")),
              patch.object(app, "launch", side_effect=lambda out, data: calls.append("launch")),
              patch.object(app, "verify", side_effect=lambda: calls.append("verified")),
              patch.object(app, "configure_ci", side_effect=lambda out: calls.append("ci")),
              patch("builtins.print")):
            if occupied:
                with self.assertRaisesRegex(RuntimeError, "DNS name"):
                    app.main()
                self.assertEqual(calls, [])
            else:
                app.main()
                self.assertEqual(calls, ["tunnel", "secret", "route", "stack", "launch", "dns", "verified", "ci"])


if __name__ == "__main__":
    unittest.main()
