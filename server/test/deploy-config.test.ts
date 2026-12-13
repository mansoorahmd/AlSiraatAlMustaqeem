// A production server refuses to start on an unsafe or broken environment (config.ts).

import { describe, it, expect } from "vitest";
import { deployProblems } from "../src/config.js";

const good = {
  DATABASE_URL: "postgres://mqrg:pw@db:5432/researchgate",
  REMOTE_BASE_URL: "https://research-gate.mqadmin.site",
  OIDC_ISSUER: "https://auth.mqadmin.site/realms/mq",
};

describe("deployable configuration", () => {
  it("a complete environment passes", () => {
    expect(deployProblems(good)).toEqual([]);
    expect(deployProblems({ ...good, OIDC_CLIENT_ID: "mq-research-gate", SSO_RECHECK_DAYS: "14" })).toEqual([]);
  });

  it("names every problem, so one fix-up round is enough", () => {
    const p = deployProblems({}).join("\n");
    expect(p).toMatch(/DATABASE_URL/);
    expect(p).toMatch(/REMOTE_BASE_URL must be the public https/);
    expect(p).toMatch(/OIDC_ISSUER must be the SSO's https/);
  });

  it("refuses plain http for the server and the issuer", () => {
    expect(deployProblems({ ...good, REMOTE_BASE_URL: "http://research-gate.mqadmin.site" })[0]).toMatch(/REMOTE_BASE_URL/);
    expect(deployProblems({ ...good, OIDC_ISSUER: "http://127.0.0.1:8080/realms/mq" })[0]).toMatch(/OIDC_ISSUER/);
  });

  it("refuses the development issuer in production", () => {
    const p = deployProblems({ ...good, OIDC_DEV_ISSUER: "https://dev-issuer.invalid/realms/mq", OIDC_DEV_JWKS_FILE: "/tmp/jwks.json" });
    expect(p).toHaveLength(2);
    expect(p.join("\n")).toMatch(/OIDC_DEV_ISSUER is for development only/);
    expect(p.join("\n")).toMatch(/OIDC_DEV_JWKS_FILE is for development only/);
  });

  it("refuses a recheck period that isn't a positive number of days", () => {
    expect(deployProblems({ ...good, SSO_RECHECK_DAYS: "never" })[0]).toMatch(/SSO_RECHECK_DAYS/);
    expect(deployProblems({ ...good, SSO_RECHECK_DAYS: "0" })[0]).toMatch(/SSO_RECHECK_DAYS/);
  });
});
