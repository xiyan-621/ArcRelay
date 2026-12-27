"use strict";

// Separate input presets from generated routes. No point list or device action is stored here.
function mountRunPresets({root, label, scope, key, capture, valid, describe, apply}) {
  root.append(document.getElementById("run-preset-template").content.cloneNode(true));
  const find = selector => root.querySelector(selector);
  const select = find("select");
  const editor = find("form");
  const input = find("input");
  const save = find('[data-action="save"]');
  const remove = find('[data-action="delete"]');
  const status = find('[role="status"]');
  const storageKey = () => "location-desk.run-presets.v1." + key();
  let items = new Map();
  find("span").textContent = label + "预设 · " + scope;
  input.setAttribute("aria-label", label + "预设名称");
  save.setAttribute("aria-label", "保存" + label + "预设");
  remove.setAttribute("aria-label", "删除" + label + "预设");

  function message(text, kind = "success") {
    status.textContent = text;
    status.dataset.kind = kind;
  }
  function sync() {
    const selected = items.get(select.value);
    if (selected) {
      // An unfinished or invalid manual edit is no longer the saved selection.
      try {
        if (JSON.stringify(capture()) !== JSON.stringify(selected)) select.value = "";
      } catch { select.value = ""; }
    }
    select.title = select.selectedOptions[0]?.text || "";
    remove.disabled = !select.value;
    if (!save.disabled) message("");
  }
  function render(name = "") {
    editor.hidden = true;
    const options = [new Option(items.size ? "选择预设" : "暂无预设", "")];
    for (const [title, value] of items) {
      const description = describe(value);
      options.push(new Option(title === description ? title : title + "  ·  " + description, title));
    }
    select.replaceChildren(...options);
    select.value = name;
    select.disabled = !items.size;
    sync();
  }
  function refresh() {
    items = new Map();
    save.disabled = false;
    try {
      const raw = localStorage.getItem(storageKey());
      const entries = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(entries)) throw new Error();
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 2) throw new Error();
        const [name, value] = entry;
        if (typeof name !== "string" || !name.trim() || name.length > 32 || !valid(value) || items.has(name)) throw new Error();
        items.set(name, value);
      }
      render();
    } catch {
      items.clear();
      save.disabled = true;
      render();
      message("无法读取此组本地预设，已保留原数据。仍可手动设置。", "error");
    }
  }
  function commit(next, name, text) {
    try {
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
    } catch {
      message("无法写入本地存储，预设未更改。", "error");
      return;
    }
    items = next;
    render(name);
    message(text);
  }
  select.addEventListener("change", () => {
    editor.hidden = true;
    const value = items.get(select.value);
    try {
      if (value) apply(value);
      sync();
    } catch (error) {
      select.value = "";
      sync();
      message(error.message, "error");
    }
  });
  save.addEventListener("click", () => {
    try {
      const value = capture();
      input.value = select.value || describe(value);
      message("");
      editor.hidden = false;
      input.select();
    } catch (error) { message(error.message, "error"); }
  });
  const cancel = () => { editor.hidden = true; message(""); save.focus(); };
  find('[data-action="cancel"]').addEventListener("click", cancel);
  input.addEventListener("keydown", event => { if (event.key === "Escape") cancel(); });
  editor.addEventListener("submit", event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return message("请输入预设名称。", "error");
    let value;
    try { value = capture(); }
    catch (error) { return message(error.message, "error"); }
    if (!valid(value)) return message("请检查参数后再保存。", "error");
    if (items.has(name) && !window.confirm("覆盖同名的" + label + "预设「" + name + "」？")) return;
    commit(new Map(items).set(name, value), name, "已保存「" + name + "」。");
  });
  remove.addEventListener("click", () => {
    const name = select.value;
    if (!items.has(name) || !window.confirm("删除" + label + "预设「" + name + "」？")) return;
    const next = new Map(items);
    next.delete(name);
    commit(next, "", "已删除预设，当前参数保留。");
  });
  refresh();
  function matchCurrent() {
    if (save.disabled) return;
    const current = JSON.stringify(capture());
    const match = [...items].find(([, value]) => JSON.stringify(value) === current);
    select.value = match ? match[0] : "";
    sync();
  }
  return {refresh, sync, matchCurrent};
}
