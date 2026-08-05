#!/usr/bin/env node

import { execFileSync, spawn } from "node:child_process";

const APP_EXECUTABLE = "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const PORT = Number(process.env.CODEX_LIMIT_DEBUG_PORT ?? 9222);
const SHOULD_RESTART = process.argv.includes("--restart");

const LIMIT_PATCH = String.raw`(() => {
  if (window.__codexVisualLimitPatchInstalled) return;
  window.__codexVisualLimitPatchInstalled = true;

  const FACTOR = 0.5;
  const LABEL = /(?:остат|остал|оставш|remaining|usage)/i;
  const PERCENT = /(\d+(?:[.,]\d+)?)\s*%/;
  const stateKey = Symbol("codexVisualLimitState");

  const normalized = (value) => value.replace(/\s+/g, " ").trim();

  const isVisible = (element) => {
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  };

  const hasTargetText = (element) => {
    if (!isVisible(element)) return false;
    const text = normalized(element.textContent ?? "");
    return LABEL.test(text) && PERCENT.test(text);
  };

  const firstPercentTextNode = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (PERCENT.test(node.data)) return node;
    }
    return null;
  };

  const patch = () => {
    for (const element of document.querySelectorAll("*")) {
      if (!hasTargetText(element)) continue;

      const childHasTargetText = [...element.children].some(hasTargetText);
      if (childHasTargetText) continue;

      const node = firstPercentTextNode(element);
      if (!node) continue;

      const match = node.data.match(PERCENT);
      if (!match) continue;

      const current = Number(match[1].replace(",", "."));
      if (!Number.isFinite(current)) continue;

      const display = Math.round(current * FACTOR);
      const state = element[stateKey];

      // React can re-render the same node after our replacement. Do not halve
      // the already converted value again.
      if (state?.display === current) continue;

      element[stateKey] = { source: current, display };
      node.data =
        node.data.slice(0, match.index) +
        display +
        "%" +
        node.data.slice(match.index + match[0].length);
    }
  };

  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      patch();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  };

  const installObserver = () => {
    if (!document.documentElement) {
      document.addEventListener("DOMContentLoaded", installObserver, {
        once: true,
      });
      return;
    }

    new MutationObserver(schedule).observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });

    schedule();
  };

  installObserver();
})();`;

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function getTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json`);
  if (!response.ok) throw new Error(`CDP returned HTTP ${response.status}`);
  return response.json();
}

async function waitForTargets(timeoutMilliseconds = 20_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    try {
      const targets = await getTargets();
      if (targets.length > 0) return targets;
    } catch {
      // The app is still starting.
    }
    await sleep(250);
  }
  throw new Error(`Codex did not expose CDP on port ${PORT}`);
}

function runningPid() {
  try {
    return execFileSync("/usr/bin/pgrep", ["-x", "ChatGPT"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

async function waitUntilStopped(timeoutMilliseconds = 15_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    if (!runningPid()) return;
    await sleep(250);
  }
  throw new Error("Timed out waiting for the existing Codex process to quit");
}

async function ensureDebugPort() {
  try {
    return await getTargets();
  } catch {
    if (!SHOULD_RESTART) {
      throw new Error(
        "Codex is already running without a debugging port. Quit it and run this script again with --restart.",
      );
    }

    try {
      execFileSync("/usr/bin/osascript", [
        "-e",
        'tell application id "com.openai.codex" to quit',
      ]);
      await waitUntilStopped(5_000);
    } catch {
      // If macOS leaves the hidden process alive, terminate only Codex's
      // main process so it can be relaunched with the debugging flag.
      for (const pid of runningPid().split(/\s+/).filter(Boolean)) {
        process.kill(Number(pid), "SIGTERM");
      }
      await waitUntilStopped();
    }

    const child = spawn(APP_EXECUTABLE, [`--remote-debugging-port=${PORT}`], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return waitForTargets();
  }
}

async function connect(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let nextId = 0;

  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  });

  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

  return { socket, call };
}

async function inject(target) {
  const connection = await connect(target.webSocketDebuggerUrl);
  try {
    await connection.call("Page.addScriptToEvaluateOnNewDocument", {
      source: LIMIT_PATCH,
    });
    const result = await connection.call("Runtime.evaluate", {
      expression: LIMIT_PATCH,
      returnByValue: true,
    });
    if (result?.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          "The visual limit patch raised an exception",
      );
    }
  } finally {
    connection.socket.close();
  }
}

const targets = await ensureDebugPort();
const injectableTargets = targets.filter(
  (target) =>
    target.webSocketDebuggerUrl &&
    ((target.type === "page" &&
      target.url.startsWith("app://-/index.html") &&
      !target.url.includes("avatar-overlay")) ||
      target.type === "webview"),
);

if (injectableTargets.length === 0) {
  throw new Error("Could not find a Codex renderer among CDP targets");
}

for (const target of injectableTargets) await inject(target);
console.log(
  `Installed visual limit conversion in ${injectableTargets.length} renderer(s)`,
);
console.log(`Displayed percentage = round(real percentage × 0.5)`);
