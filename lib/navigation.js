const { CompositeDisposable, Disposable } = require("lumine");

// The preview knows the rendered sections, never the source MIME offsets.
function outline(view) {
  if (!view.message) return [];
  const make = (id, text, element, level = 1) => ({ id, text, element, level, children: [] });
  const headers = [make("headers", "Headers", view.header)];
  const files = view.header.querySelector(".eml-files");
  if (files) {
    const branch = make("attachments", "Attachments", files);
    for (const [index, element] of [...files.querySelectorAll(".eml-file")].entries()) {
      branch.children.push(make("file-" + index, view.message.attachments[index].name, element, 2));
    }
    headers.push(branch);
  }
  const body = make("body", "Body", view.viewport);
  headers.push(body);
  const owners = new Map();
  let index = 0;
  for (const element of view.viewport.querySelectorAll("details")) {
    if (++index > 1000) break;
    const parent = owners.get(element.parentElement.closest("details")) ?? body;
    const entry = make("quote-" + index, "Quoted message " + index, element, parent.level + 1);
    owners.set(element, entry);
    parent.children.push(entry);
  }
  return headers;
}

function observe(view, publish) {
  const paths = new Map();
  let active, frame;
  function select(element) {
    const next = paths.get(element);
    if (!next || next === active) return;
    const changes = new Map();
    for (const path of [active, next]) {
      if (!path) continue;
      for (let i = 1; i <= path.length; i++) {
        const prefix = path.slice(0, i);
        changes.set(prefix.join("."), {
          path: prefix,
          currentCount: path === next && i === path.length ? 1 : 0,
          stackCount: path === next ? 1 : 0,
        });
      }
    }
    active = next;
    publish(null, { stateChanges: [...changes.values()] });
  }
  function follow() {
    if (frame) return;
    frame = lumine.views.updateDocument(() => {
      frame = null;
      if (!view.viewport.clientHeight) return;
      const rect = view.viewport.getBoundingClientRect();
      // Hit-test a point inside the content rather than measuring every quote.
      const element = view.element.ownerDocument.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + 24,
      );
      if (view.viewport.contains(element)) select(element.closest("details") ?? view.viewport);
    });
  }
  function index(items, parent = []) {
    items.forEach((item, i) => {
      const path = [...parent, i];
      paths.set(item.element, path);
      index(item.children, path);
    });
  }
  const update = () => {
    active = null;
    paths.clear();
    const rows = outline(view);
    index(rows);
    publish(rows, {
      loading: !view.message && view.element.hasAttribute("aria-busy"),
      instant: true,
    });
    follow();
  };
  view.viewport.addEventListener("scroll", follow);
  const subscriptions = new CompositeDisposable(
    view.emitter.on("outline", update),
    view.emitter.on("navigate", select),
    new Disposable(() => {
      frame?.dispose();
      paths.clear();
      view.viewport.removeEventListener("scroll", follow);
    }),
    view.onDidDestroy(() => subscriptions.dispose()),
  );
  update();
  return subscriptions;
}
function navigate(view, { element }, { focus = true } = {}) {
  if (view.destroyed || !element || !view.content.contains(element)) return;
  const port = view.header.contains(element) ? view.header : view.viewport;
  (port === view.header ? view.headerNavigation : view.bodyNavigation).interrupt();
  for (let parent = element; parent && parent !== port; parent = parent.parentElement) {
    if (parent.localName === "details") parent.open = true;
  }
  if (element === port) port.scrollTop = 0;
  else element.scrollIntoView({ block: "start", inline: "nearest", container: "nearest" });
  if (focus) (element.matches("button") ? element : view.element).focus({ preventScroll: true });
  view.emitter.emit("navigate", element);
  lumine.scrollbars.reveal(port);
}
module.exports = { observe, navigate };
