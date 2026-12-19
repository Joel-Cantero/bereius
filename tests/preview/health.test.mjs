import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const checkName = "Amplify Gen 3: bereius (preview)";
const amplifyAppId = 4869747;

async function getPreviewURL() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_HEAD_SHA } = process.env;
  assert.ok(GITHUB_TOKEN && GITHUB_REPOSITORY, "GitHub API credentials are required");
  assert.match(PR_HEAD_SHA ?? "", /^[a-f0-9]{40}$/i, "A full PR head SHA is required");

  const endpoint = new URL(
    `https://api.github.com/repos/${GITHUB_REPOSITORY}/commits/${PR_HEAD_SHA}/check-runs`,
  );
  endpoint.searchParams.set("check_name", checkName);
  for (let attempt = 0; attempt < 36; attempt++) {
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    assert.ok(response.ok, `GitHub checks API returned HTTP ${response.status}`);
    const { check_runs: checks } = await response.json();
    const check = checks.find(
      (run) => run.app?.id === amplifyAppId && run.head_sha === PR_HEAD_SHA,
    );
    if (check?.status === "completed") {
      assert.equal(
        check.conclusion,
        "success",
        `Amplify Preview did not succeed for ${PR_HEAD_SHA}`,
      );
      const links = [
        check.details_url,
        ...(`${check.output?.summary ?? ""}\n${check.output?.text ?? ""}`.match(
          /https:\/\/[a-z0-9.-]+/gi,
        ) ?? []),
      ];
      const preview = links.find((link) =>
        /^https:\/\/[a-z0-9-]+--bereius\.amplify\.app(?:\/|$)/i.test(link ?? ""),
      );
      assert.ok(preview, "The Amplify check did not publish a Bereius preview URL");
      return new URL(preview);
    }
    await delay(15_000);
  }
  assert.fail(`Timed out waiting for Amplify Preview for ${PR_HEAD_SHA}`);
}

test("the PR preview responds and can reach its database", async () => {
  const preview = await getPreviewURL();
  const response = await fetch(new URL("/api/health", preview), {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200);
  const { status, database } = await response.json();
  assert.equal(status, "ok");
  assert.equal(database, "ok");
});
