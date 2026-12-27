"""The gate registry must stay in sync with the actual hook/CI configs."""

import re
from pathlib import Path
from typing import Any

import yaml

from tools.gates import DETERMINISTIC_GATES, GateStage, gates_for_stage

REPO_ROOT = Path(__file__).resolve().parent.parent
FORGE_REPO = "https://github.com/poipoi300/forge"
FORGE_REV = "1e295c2b47d65a2274388cd154866626ec6f404a"
FORGE_HOOKS = {
    "trailing-whitespace",
    "end-of-file-fixer",
    "check-merge-conflict",
    "check-case-conflict",
    "check-added-large-files",
    "check-yaml",
    "check-toml",
    "check-json",
    "debug-statements",
    "detect-private-key",
    "no-todo",
    "gitleaks",
    "semgrep",
}
# Commit-stage hooks that CI's language jobs run directly.
CI_DIRECT = {
    "ruff-format": "ruff format --check",
    "ruff-check": "ruff check",
    "mypy": "mypy .",
    "biome": "biome check --error-on-warnings .",
    "tsc": "bun run typecheck",
    "cargo-fmt": "cargo fmt --manifest-path rust/Cargo.toml --check",
    "cargo-clippy": "cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings",
}


def _precommit_repos() -> list[dict[str, Any]]:
    config = yaml.safe_load((REPO_ROOT / ".pre-commit-config.yaml").read_text(encoding="utf-8"))
    repos: list[dict[str, Any]] = config["repos"]
    return repos


def _precommit_hooks() -> list[dict[str, Any]]:
    return [hook for repo in _precommit_repos() for hook in repo["hooks"]]


def test_registry_matches_precommit_config() -> None:
    registry_ids = {g.name for g in DETERMINISTIC_GATES}
    assert registry_ids == {hook["id"] for hook in _precommit_hooks()}


def test_registry_stages_match_precommit_config() -> None:
    config_stages = {hook["id"]: tuple(hook.get("stages", ["pre-commit"])) for hook in _precommit_hooks()}
    assert {g.name: (g.stage.value,) for g in DETERMINISTIC_GATES} == config_stages


def test_shared_hooks_come_from_forge_at_the_pinned_commit() -> None:
    remote = [repo for repo in _precommit_repos() if repo["repo"] != "local"]
    assert [(repo["repo"], repo["rev"]) for repo in remote] == [(FORGE_REPO, FORGE_REV)]
    assert {hook["id"] for hook in remote[0]["hooks"]} == FORGE_HOOKS


def test_project_hooks_are_local_system_hooks() -> None:
    local = [hook for repo in _precommit_repos() if repo["repo"] == "local" for hook in repo["hooks"]]
    assert {hook["language"] for hook in local} == {"system"}


def test_push_stage_holds_only_slow_gates() -> None:
    assert {g.name for g in gates_for_stage(GateStage.PUSH)} == {"gitleaks", "semgrep", "tests-and-diff-coverage"}


def test_ci_enforced_gates_appear_in_workflow() -> None:
    workflow_text = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    ci_gates = {g.name for g in DETERMINISTIC_GATES if g.ci_enforced}
    assert ci_gates == set(CI_DIRECT) | FORGE_HOOKS
    for evidence in CI_DIRECT.values():
        assert evidence in workflow_text


def test_ci_runs_every_forge_hook_through_pre_commit() -> None:
    config = yaml.safe_load((REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
    steps = config["jobs"]["forge-hooks"]["steps"]
    assert steps[0]["with"]["fetch-depth"] == 0  # gitleaks scans the history
    commit = next(step for step in steps if step.get("name") == "Commit-stage forge hooks")
    assert set(commit["env"]["SKIP"].split(",")) == set(CI_DIRECT)
    assert commit["run"] == "uv run --no-sync pre-commit run --all-files"
    commands = [step["run"] for step in steps if "run" in step]
    for hook in ("gitleaks", "semgrep"):
        assert f"uv run --no-sync pre-commit run {hook} --hook-stage pre-push --all-files" in commands


def test_ci_runs_unit_tests_without_a_browser_dependency() -> None:
    config = yaml.safe_load((REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
    job = config["jobs"]["unit-tests"]
    assert job["needs"] == "build-js"
    commands = [step["run"] for step in job["steps"] if "run" in step]
    assert "uv run pytest -q" in commands
    assert "bun test ./src ./tools" in commands
    for workflow in (REPO_ROOT / ".github/workflows").glob("*.yml"):
        text = workflow.read_text(encoding="utf-8")
        for browser_dependency in ("playwright", "test:js", "e2e_coverage.sh", "stack_coverage_gate.sh", "E2E_LCOV"):
            assert browser_dependency not in text, f"{workflow.name}: hosted browser dependency {browser_dependency}"


def test_local_push_gate_keeps_browser_tests_and_combined_coverage() -> None:
    gate = next(g for g in DETERMINISTIC_GATES if g.name == "tests-and-diff-coverage")
    assert gate.stage is GateStage.PUSH
    assert gate.ci_enforced is False
    hook = next(h for h in _precommit_hooks() if h["id"] == gate.name)
    assert hook["entry"] == "bash tools/stack_coverage_gate.sh"
    script = (REPO_ROOT / "tools/stack_coverage_gate.sh").read_text(encoding="utf-8")
    assert "bash tools/e2e_coverage.sh" in script
    assert "${DIFF_COVER_FAIL_UNDER:-90}" in script
    assert '"${REPORTS}/python.lcov" "${E2E_LCOV}"' in script
    assert '--bun "${REPORTS}/unit/lcov.info"' in script


def test_workflow_actions_are_pinned_to_commit_shas() -> None:
    pinned = re.compile(r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")
    for workflow in (REPO_ROOT / ".github" / "workflows").glob("*.yml"):
        for line in workflow.read_text(encoding="utf-8").splitlines():
            stripped = line.strip().removeprefix("- ")
            if not stripped.startswith("uses:"):
                continue
            action = stripped.removeprefix("uses:").split("#")[0].strip()
            if action.startswith("./"):
                continue
            assert pinned.match(action), f"{workflow.name}: {action} is not pinned to a commit SHA"
