import assert from "node:assert/strict";
import test from "node:test";
import { constantTimeTokenMatch, isAllowedAppRole, parseCliArgs } from "../security.js";

test("constantTimeTokenMatch rejects missing, mismatched length, or wrong tokens", () => {
  assert.equal(constantTimeTokenMatch(undefined, "secret-token"), false);
  assert.equal(constantTimeTokenMatch("", "secret-token"), false);
  assert.equal(constantTimeTokenMatch("short", "secret-token"), false);
  assert.equal(constantTimeTokenMatch("secret-tokeN", "secret-token"), false);
  assert.equal(constantTimeTokenMatch("secret-token", "secret-token"), true);
});

test("isAllowedAppRole accepts strictly citizen, operator, observer", () => {
  assert.equal(isAllowedAppRole("citizen"), true);
  assert.equal(isAllowedAppRole("operator"), true);
  assert.equal(isAllowedAppRole("observer"), true);
  assert.equal(isAllowedAppRole("guest"), false);
  assert.equal(isAllowedAppRole("admin"), false);
  assert.equal(isAllowedAppRole(undefined), false);
});

test("parseCliArgs parses flags and reason values accurately", () => {
  const parsed = parseCliArgs([
    "--action",
    "create",
    "--email",
    "op@suarakota.local",
    "--role",
    "operator",
    "--reason",
    "onboarding_m1",
  ]);
  assert.equal(parsed.action, "create");
  assert.equal(parsed.email, "op@suarakota.local");
  assert.equal(parsed.role, "operator");
  assert.equal(parsed.reason, "onboarding_m1");
});
