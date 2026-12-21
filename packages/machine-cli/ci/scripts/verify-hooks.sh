#!/usr/bin/env bash
# What is specific to machine in the CI verification of a published build. Sourced by the shared scripts of @wadeck-app/shared-cli
# (node_modules/@wadeck-app/shared-cli/ci/verify/README.md), never run: see the verify-install and verify-update jobs of publish.yml.
# Run locally: needs bash (git-bash on Windows), node >= 24, npm configured for GitHub Packages (a token with read:packages), then
#   VERIFY_PACKAGE=@wadeck-app/machine-cli VERIFY_BIN=machine VERIFY_CONFIG_DIR_VAR=MACHINE_CONFIG_DIR \
#   VERIFY_HOOKS=packages/machine-cli/ci/scripts/verify-hooks.sh \
#   bash node_modules/@wadeck-app/shared-cli/ci/verify/verify-install.sh <version>      (or verify-update.sh)
# Everything runs in a temp folder; the daemon listens on loopback ports only and is stopped at the end (or on a failure).
# Only the hooks below may be defined here (a test checks it); everything generic lives in shared-cli.

DAEMON_PID=""

# app-core: its config folder and port point at this temp environment, so `machine cli register` never reaches the real app-core of the machine
# and leaves its pending registration in the temp folder (nothing listens on the port: app-core is "not running").
verify_hook_isolate() {
  export APP_CORE_CONFIG_DIR="$VERIFY_ROOT/app-core"
  mkdir -p "$APP_CORE_CONFIG_DIR"
  local port
  port="$(free_port)"
  export APP_CORE_PORT="$port"
  echo "app-core is not running: APP_CORE_PORT=$port (nothing listens there), APP_CORE_CONFIG_DIR=$APP_CORE_CONFIG_DIR"
}

# The daemon runs in the background of the script, on two free loopback ports (never the default ones: another daemon may hold them), with
# its stdout and stderr in files. The peer listener binds 127.0.0.1 only: nothing here is reachable from the network.
start_daemon() {
  local api peer attempt
  api="$(free_port)"
  peer="$api"
  while [ "$peer" = "$api" ]; do
    peer="$(free_port)"
  done
  machine daemon --api-port "$api" --peer-port "$peer" --peer-host 127.0.0.1 > "$VERIFY_ROOT/daemon-stdout.txt" 2> "$VERIFY_ROOT/daemon-stderr.txt" &
  DAEMON_PID=$!
  for attempt in $(seq 1 60); do
    if grep -q 'local API' "$VERIFY_ROOT/daemon-stdout.txt" 2> /dev/null; then
      echo "ok: the daemon runs (api $api, peers $peer): $(tr -d '\r' < "$VERIFY_ROOT/daemon-stdout.txt" | head -n 1)"
      return 0
    fi
    if ! daemon_alive; then
      cp "$VERIFY_ROOT/daemon-stdout.txt" "$(last_stdout_file)"
      cp "$VERIFY_ROOT/daemon-stderr.txt" "$(last_stderr_file)"
      fail "the daemon exited before it was ready (its output is above and in the annotation)"
    fi
    sleep 1
  done
  cp "$VERIFY_ROOT/daemon-stdout.txt" "$(last_stdout_file)"
  cp "$VERIFY_ROOT/daemon-stderr.txt" "$(last_stderr_file)"
  fail "the daemon was not ready after 60 s"
}

daemon_alive() {
  [ -n "$DAEMON_PID" ] && command kill -0 "$DAEMON_PID" 2> /dev/null
}

# `machine stop` reaches the running daemon through the config folder: it also proves the CLI found THIS daemon.
stop_daemon() {
  run_cli stop || fail "machine stop exited with status $?"
  assert_contains "machine stop" "daemon stopped" "$(last_stdout)"
  local attempt
  for attempt in $(seq 1 20); do
    daemon_alive || return 0
    sleep 1
  done
  fail "the daemon process $DAEMON_PID is still alive 20 s after machine stop"
}

# The packaged app-module is there, and `machine cli register` defers it (app-core is not running) into the temp folders.
assert_app_module_registered() {
  local version package_dir
  version="$(installed_version)"
  package_dir="$(installed_package_dir)"
  assert_file "the packaged manifest of the app-module" "$package_dir/app-module/manifest.json"
  assert_contains "the packaged manifest of the app-module" "\"id\": \"machine\"" "$(cat "$package_dir/app-module/manifest.json")"
  assert_contains "the packaged manifest of the app-module" "\"version\": \"$version\"" "$(cat "$package_dir/app-module/manifest.json")"
  assert_file "the updater bundle of the package" "$package_dir/machine-updater.cjs"
  run_cli cli register --json || fail "machine cli register exited with status $? (it must defer when app-core is not running)"
  assert_contains "machine cli register" "not running, left" "$(last_stdout)"
  # The copy app-core will load at its next start lives in the machine config folder: it must survive an update or removal of the npm folder.
  assert_file "the staged copy of the app-module" "$VERIFY_CONFIG_DIR/app-module/$version/manifest.json"
  assert_file "the pending registration for app-core" "$APP_CORE_CONFIG_DIR/modules/machine.json"
}

# Functional smoke test: init, daemon, status, stop, then the app-module.
verify_hook_install() {
  local version
  version="$(installed_version)"
  run_cli init --name ci-verify || fail "machine init exited with status $?"
  assert_contains "machine init" "initialized \"ci-verify\"" "$(last_stdout)"
  start_daemon
  run_cli status || fail "machine status exited with status $?"
  assert_contains "machine status" "ci-verify" "$(last_stdout)"
  assert_contains "machine status" "Version      $version" "$(last_stdout)"
  stop_daemon
  assert_app_module_registered
}

# The previous build is installed: it gets an identity and a running daemon, which the update then has to deal with.
verify_hook_after_previous_install() {
  PREVIOUS_VERSION="$(installed_version)"
  run_cli init --name ci-verify || fail "machine init exited with status $?"
  start_daemon
}

# Without a startup job nothing relaunches a daemon that post-update stops, so it keeps running the previous version (the update says so:
# "A daemon you started by hand keeps running the previous version until you restart it"). A restart runs the new one.
verify_hook_after_update() {
  local version
  version="$(installed_version)"
  run_cli status || fail "machine status exited with status $?"
  assert_contains "machine status after the update (the daemon still runs the previous version)" "$PREVIOUS_VERSION" "$(last_stdout)"
  stop_daemon
  start_daemon
  run_cli status || fail "machine status exited with status $?"
  assert_contains "machine status after the restart (the daemon runs the updated version)" "$version" "$(last_stdout)"
  assert_app_module_registered
}

# Whatever a hook started must not outlive the script: a failed step must not leave a daemon on the runner or on the developer machine.
verify_hook_cleanup() {
  daemon_alive || return 0
  run_cli stop > /dev/null 2>&1 || true
  if daemon_alive; then
    command kill "$DAEMON_PID" > /dev/null 2>&1 || true
  fi
}
