// Editor helpers shared by every lab page: saved drafts, example confirmation,
// block move buttons and the phone-sized run button.
(function () {
  "use strict";

  const KEY = "roboscript-code-";
  const read = lab => { try { return JSON.parse(localStorage.getItem(KEY + lab)) || {}; } catch (_) { return {}; } };
  const write = (lab, data) => { try { localStorage.setItem(KEY + lab, JSON.stringify(data)); } catch (_) {} };

  // Every block piece as [name, [input and select values in DOM order]].
  function serializeBlocks(workspace) {
    return Array.from(workspace.querySelectorAll(".block-piece"), piece => [piece.dataset.name, Array.from(piece.querySelectorAll("input, select"), input => input.value)]);
  }

  // Keeps a lab's code (per language) and blocks in localStorage, and restores them on load.
  // options: lab, editor, select, workspace, drafts (the lab's draft object),
  //          addBlock(name) appends a default piece, refreshBlocks(), applyLanguage()
  function persist(options) {
    const { lab, editor, select, workspace, drafts } = options;
    const saved = read(lab);
    Object.keys(drafts).concat(["python", "ros2"]).forEach(language => {
      if (typeof saved[language] === "string") drafts[language] = saved[language];
    });
    if (workspace && Array.isArray(saved.blocks) && saved.blocks.length && !workspace.querySelector(".block-piece")) {
      saved.blocks.forEach(([name, values]) => {
        try {
          options.addBlock(name);
          const pieces = workspace.querySelectorAll(".block-piece");
          const piece = pieces[pieces.length - 1];
          if (!piece || piece.dataset.name !== name) return;
          Array.from(piece.querySelectorAll("input, select")).forEach((input, i) => { if (values && values[i] !== undefined) input.value = values[i]; });
        } catch (_) {}
      });
      if (options.refreshBlocks) options.refreshBlocks();
    }
    if (select.value !== "blocks") editor.value = drafts[select.value] || "";
    if (saved.language && saved.language !== select.value && Array.from(select.options).some(option => option.value === saved.language)) {
      select.value = saved.language;
      options.applyLanguage();
    }
    editor.dispatchEvent(new Event("input"));

    let timer = 0;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (select.value !== "blocks") drafts[select.value] = editor.value;
        const data = { language: select.value };
        Object.keys(drafts).forEach(language => { if (language !== "blocks") data[language] = drafts[language] || ""; });
        if (workspace) data.blocks = serializeBlocks(workspace);
        write(lab, data);
      }, 250);
    };
    editor.addEventListener("input", save);
    select.addEventListener("change", save);
    if (workspace) {
      new MutationObserver(save).observe(workspace, { childList: true });
      workspace.addEventListener("input", save);
      workspace.addEventListener("change", save);
    }
    addEventListener("pagehide", () => { if (timer) { clearTimeout(timer); timer = 0; save(); } });
  }

  // Replaces the editor text as one undoable edit (Ctrl+Z brings the old code back).
  function replaceCode(editor, text) {
    editor.focus();
    editor.select();
    let done = false;
    try { done = document.execCommand("insertText", false, text); } catch (_) {}
    if (!done || editor.value !== text) { editor.value = text; editor.dispatchEvent(new Event("input")); }
    editor.setSelectionRange(0, 0);
    editor.scrollTop = 0;
  }

  // Asks before an example replaces work that is not already an example.
  function confirmCode(current, examples) {
    const text = current.trim();
    if (!text || examples.some(example => example && example.trim() === text)) return true;
    return confirm("지금 작성한 코드가 예제로 바뀌어요. 바꾼 뒤에도 Ctrl+Z로 되돌릴 수 있어요. 예제를 불러올까요?");
  }
  function confirmBlocks(workspace) {
    if (!workspace.querySelector(".block-piece")) return true;
    if (workspace.dataset.example === JSON.stringify(serializeBlocks(workspace))) return true;
    return confirm("작업 공간의 블록이 모두 예제로 바뀌어요. 예제를 불러올까요?");
  }
  function markExample(workspace) { workspace.dataset.example = JSON.stringify(serializeBlocks(workspace)); }

  // Up/down buttons so blocks can be reordered without drag and drop (touch screens).
  function moveButtons(piece, onChange) {
    const make = (label, text, step) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "block-move";
      button.textContent = text;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.addEventListener("click", () => {
        const sibling = step < 0 ? piece.previousElementSibling : piece.nextElementSibling;
        if (!sibling || !sibling.classList.contains("block-piece")) return;
        piece.parentNode.insertBefore(piece, step < 0 ? sibling : sibling.nextElementSibling);
        onChange();
        button.focus();
      });
      return button;
    };
    const fragment = document.createDocumentFragment();
    fragment.append(make("블록을 위로", "↑", -1), make("블록을 아래로", "↓", 1));
    return fragment;
  }

  // A run/stop button next to the editor for narrow screens, mirroring the lab's own buttons.
  function mobileRun(foot, runButton, stopButton) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mobile-run";
    const sync = () => {
      const running = !stopButton.disabled;
      button.textContent = running ? "■ 정지" : "▶ 실행";
      button.classList.toggle("is-running", running);
    };
    button.addEventListener("click", () => {
      if (!stopButton.disabled) { stopButton.click(); return; }
      runButton.click();
      // On a phone the simulation sits above the editor: bring it into view so the run can be watched.
      if (!stopButton.disabled) runButton.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
    new MutationObserver(sync).observe(stopButton, { attributes: true, attributeFilter: ["disabled"] });
    sync();
    foot.prepend(button);
  }

  // The last run's error shown right under the editor, with the failing line number (or block) marked.
  // reset() also puts the editor badge back to READY and closes the AI tip box; it runs on a language change.
  function errorBox(options) {
    const { editor, nums, workspace, foot, select, status, hint } = options;
    const box = document.createElement("div");
    box.className = "editor-error";
    box.hidden = true;
    box.setAttribute("role", "alert");
    foot.parentNode.insertBefore(box, foot);
    const clear = () => {
      box.hidden = true;
      box.textContent = "";
      nums.querySelectorAll(".err-line").forEach(el => el.classList.remove("err-line"));
      if (workspace) workspace.querySelectorAll(".block-error").forEach(el => el.classList.remove("block-error"));
    };
    const reset = () => {
      clear();
      if (status && status.textContent === "ERROR") status.textContent = "READY";
      if (hint && hint.dataset.state !== "loading") hint.hidden = true;
    };
    function show(message) {
      clear();
      box.textContent = message;
      box.hidden = false;
      const line = /^(\d+)행/.exec(message);
      if (line && editor.offsetParent) {
        const n = Number(line[1]);
        const mark = nums.children[n - 1];
        if (mark) mark.classList.add("err-line");
        const height = parseFloat(getComputedStyle(editor).lineHeight) || 20;
        if ((n - 1) * height < editor.scrollTop || n * height > editor.scrollTop + editor.clientHeight) editor.scrollTop = Math.max(0, (n - 3) * height);
      }
      const block = /^(\d+)번째 블록/.exec(message);
      if (block && workspace) {
        const piece = workspace.querySelectorAll(".block-piece")[Number(block[1]) - 1];
        if (piece) { piece.classList.add("block-error"); piece.scrollIntoView({ block: "nearest" }); }
      }
    }
    editor.addEventListener("input", clear);
    if (workspace) { workspace.addEventListener("input", clear); workspace.addEventListener("change", clear); }
    if (select) select.addEventListener("change", reset);
    return { show, clear, reset };
  }

  // Disables the language picker and the example button while a run is going (the stop button is enabled),
  // so the editor always shows the program that is actually running.
  function lockWhileRunning(stopButton, controls) {
    const sync = () => {
      const running = !stopButton.disabled;
      controls.forEach(control => {
        control.disabled = running;
        if (running) control.title = "실행 중에는 바꿀 수 없어요. 먼저 정지해 주세요.";
        else control.removeAttribute("title");
      });
    };
    new MutationObserver(sync).observe(stopButton, { attributes: true, attributeFilter: ["disabled"] });
    sync();
  }

  window.EditorTools = { lockWhileRunning, persist, replaceCode, confirmCode, confirmBlocks, markExample, moveButtons, mobileRun, serializeBlocks, errorBox };
})();
