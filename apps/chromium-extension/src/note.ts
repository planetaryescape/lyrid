import { MAX_NOTE_LENGTH } from "@marginalia/capture/limits";

function edit(port: MessagePort, passage: string) {
  const form = document.querySelector("form")!;
  const field = document.querySelector("textarea")!;
  const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const feedback = document.querySelector<HTMLElement>("#feedback")!;
  const quote = document.querySelector<HTMLElement>("#quote")!;
  let sending = false;
  let confirming = false;
  let failed = false;
  quote.textContent = passage;
  form.hidden = false;

  function controls() {
    field.readOnly = sending;
    save.disabled =
      sending || !field.value.trim() || field.value.length > MAX_NOTE_LENGTH;
    cancel.disabled = sending;
    save.textContent = sending ? "Saving…" : failed ? "Try again" : "Save note";
    cancel.textContent = confirming ? "Discard" : "Cancel";
  }
  function close() {
    if (sending) return;
    if (!confirming && field.value.trim()) {
      confirming = true;
      feedback.textContent = "Discard your unsaved note?";
      controls();
      cancel.focus();
      return;
    }
    port.postMessage({ type: "cancel" });
  }
  function input() {
    failed = false;
    confirming = false;
    field.style.height = "auto";
    field.style.height = `${Math.min(194, field.scrollHeight)}px`;
    const remaining = MAX_NOTE_LENGTH - field.value.length;
    feedback.textContent =
      remaining < 0
        ? "Shorten your note by " +
          (-remaining).toLocaleString() +
          " characters."
        : remaining < 120
          ? `${remaining} characters left`
          : "";
    controls();
  }
  field.addEventListener("input", input);
  cancel.addEventListener("click", close);
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.repeat) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey) &&
      !save.disabled
    ) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (save.disabled || sending) return;
    sending = true;
    confirming = false;
    feedback.textContent = "";
    controls();
    port.postMessage({ type: "write", note: field.value.trim() });
  });
  port.onmessage = (event) => {
    if (event.data?.type !== "failed" || typeof event.data.message !== "string")
      return;
    sending = false;
    failed = true;
    feedback.textContent = event.data.message;
    controls();
    field.focus();
  };
  const size = () =>
    port.postMessage({
      type: "size",
      height: Math.ceil(form.getBoundingClientRect().height),
    });
  new ResizeObserver(size).observe(form);
  size();
  field.focus({ preventScroll: true });
}

function receive(event: MessageEvent) {
  if (
    event.source !== window.parent ||
    event.data?.type !== "marginalia-note" ||
    !location.hash ||
    event.data.key !== location.hash.slice(1) ||
    typeof event.data.passage !== "string" ||
    !event.ports[0]
  )
    return;
  window.removeEventListener("message", receive);
  edit(event.ports[0], event.data.passage);
}
if (window.parent !== window) window.addEventListener("message", receive);
