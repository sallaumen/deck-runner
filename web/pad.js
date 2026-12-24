function connectPad(backAction, stepTask) {
  const frontDialog = () => document.querySelector("#station-dialog[open]") ||
    document.querySelector("dialog[open]");
  function move(key) {
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    const sign = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
    const active = document.activeElement;
    if (!vertical && active.matches(".job-title") && stepTask?.(sign)) return;
    if (!vertical && active.matches(".weekly-table")) {
      active.dispatchEvent(new KeyboardEvent("keydown",{key}));
      return;
    }
    if (!vertical && active.matches('input[type="range"]')) {
      active.stepUp(sign);
      active.dispatchEvent(new Event("input", { bubbles:true }));
      return;
    }
    if (
      vertical &&
      active?.matches("[data-scroll]") &&
      active.scrollHeight > active.clientHeight
    ) {
      const before = active.scrollTop;
      active.scrollBy(0, sign * active.clientHeight * 0.6);
      if (before !== active.scrollTop) return;
    }
    if (key==="ArrowDown" && active.matches(".weekly-table")) {
      document.getElementById("weekly-back").focus();
      return;
    }
    // Cross wide gaps within the same row before considering nearby controls.
    const root = (!vertical && active.closest("header, .interval-controls")) ||
      frontDialog() || document;
    if (vertical && root.id === "interval-dialog") {
      const rows = [...root.querySelectorAll("#interval-rows button:enabled")];
      if (rows.length) {
        const index = active.id === "interval-back" ? rows.length : rows.indexOf(active);
        const target = rows[index + sign] || document.getElementById(sign > 0 ? "interval-back" : "interval-prev");
        if (index >= 0 || sign > 0) {
          target.setAttribute("data-pad-focus", "");
          target.focus();
        }
        return;
      }
    }
    const candidates = [
      ...root.querySelectorAll(
        'button:enabled, a[href], input:enabled, select:enabled, summary, [tabindex="0"]',
      ),
    ].filter((el) => el.getClientRects().length && !el.closest("[hidden]"));
    const rect = (el) => el.getBoundingClientRect();
    const origin = candidates.includes(active) ? rect(active) : null;
    let best = candidates.find(item => item.id === "switch") || candidates[0],
      cost = Infinity;
    if (origin) {
      best = null;
      for (const item of candidates) {
        if (item === active) continue;
        const r = rect(item);
        const dx = (r.left + r.right - origin.left - origin.right) / 2;
        const dy = (r.top + r.bottom - origin.top - origin.bottom) / 2;
        const forward = sign * (vertical ? dy : dx);
        if (forward <= 2) continue;
        // A full-width scroll area is directly below even a right-aligned control.
        const perpendicular = vertical && item.matches("[data-scroll]")
          ? Math.max(0, Math.abs(dx) - r.width / 2)
          : Math.abs(vertical ? dx : dy);
        const score = forward + perpendicular * 3;
        if (score < cost) {
          best = item;
          cost = score;
        }
      }
    }
    if (best) {
      best.setAttribute("data-pad-focus", "");
      best.focus();
    } else if (vertical && root === document && document.documentElement.scrollHeight > innerHeight)
      window.scrollBy(0, (sign * innerHeight) / 2);
  }
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (!e.repeat) backAction();
    } else if (
      !(e.target instanceof HTMLInputElement) &&
      e.key.startsWith("Arrow") &&
      !(
        e.target instanceof HTMLSelectElement &&
        e.key !== "ArrowRight" &&
        e.key !== "ArrowLeft"
      )
    ) {
      e.preventDefault();
      move(e.key);
    }
  });
  function shoulder(forward) {
    const dialog = frontDialog();
    if (dialog) {
      const query = dialog.querySelector("#log-query");
      if ((query?.value || dialog.querySelector('#log-issues[aria-pressed=true]')) && query?.getClientRects().length) {
        dialog.querySelector(forward ? "#log-next" : "#log-prev").click();
        return;
      }
      const week = dialog.querySelector("#weekly-period [aria-pressed=true]");
      if (week) {
        const target = forward ? week.nextElementSibling : week.previousElementSibling;
        target?.click();
        target?.focus();
      } else {
        dialog.querySelector(forward ? "#interval-next" : "#interval-prev")?.click();
      }
      return;
    }
    const region = document.activeElement.closest(".board,.project-activity");
    const pages = region?.querySelector(".pager:not([hidden])");
    if (!pages?.getClientRects().length) return;
    const arrow = forward ? pages.lastElementChild : pages.firstElementChild;
    if (arrow.getAttribute("aria-disabled") === "true") return;
    arrow.focus({preventScroll:true});
    arrow.setAttribute("data-pad-focus", "");
    arrow.click();
  }
  let frame = 0,
    held = "",
    repeatAt = 0;
  function poll(time) {
    frame = 0;
    if (document.hidden) return;
    const pads = [...navigator.getGamepads()].filter(
      (p) => p?.mapping === "standard",
    );
    if (!pads.length) {
      held = "";
      return;
    }
    let input = "";
    for (const p of pads) {
      const pressed = (i) => p.buttons[i]?.pressed;
      const [x, y] = p.axes;
      input = pressed(1)
        ? "back"
        : pressed(0)
          ? "accept"
          : pressed(4) ? "previous"
          : pressed(5) ? "next"
          : pressed(12)
            ? "ArrowUp"
            : pressed(13)
              ? "ArrowDown"
              : pressed(14)
                ? "ArrowLeft"
                : pressed(15)
                  ? "ArrowRight"
                  : Math.max(Math.abs(x), Math.abs(y)) < 0.55
                    ? ""
                    : Math.abs(x) > Math.abs(y)
                      ? x > 0
                        ? "ArrowRight"
                        : "ArrowLeft"
                      : y > 0
                        ? "ArrowDown"
                        : "ArrowUp";
      if (input) break;
    }
    if (
      input &&
      document.hasFocus() &&
      (input !== held || (input.startsWith("Arrow") && time >= repeatAt))
    ) {
      if (input === "back") backAction();
      else if (input === "previous" || input === "next") shoulder(input === "next");
      else if (input === "accept") {
        const active = document.activeElement;
        if (active.matches('input[type="range"]')) {
          active.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
        } else if (active instanceof HTMLSelectElement && active.length) {
          active.selectedIndex = (active.selectedIndex + 1) % active.length;
          active.dispatchEvent(new Event("change"));
        } else if (active.matches("button, a, input, summary")) active.click();
      } else move(input);
      repeatAt = time + (input === held ? 160 : 400);
    }
    held = input;
    frame = requestAnimationFrame(poll);
  }
  const start = () => {
    if (!frame && !document.hidden && navigator.getGamepads)
      frame = requestAnimationFrame(poll);
  };
  window.addEventListener("gamepadconnected", start);
  document.addEventListener("visibilitychange", start);
  start();
}
