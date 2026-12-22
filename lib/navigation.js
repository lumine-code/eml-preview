const { CompositeDisposable } = require("lumine");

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
  const update = () =>
    publish(outline(view), {
      loading: !view.message && view.element.hasAttribute("aria-busy"),
      instant: true,
    });
  const subscriptions = new CompositeDisposable(
    view.emitter.on("outline", update),
    view.onDidDestroy(() => subscriptions.dispose()),
  );
  update();
  return subscriptions;
}
function navigate(view, { element }, { focus = true } = {}) {
  if (view.destroyed || !element || !view.content.contains(element)) return;
  const port = view.header.contains(element) ? view.header : view.viewport;
  for (let parent = element; parent && parent !== port; parent = parent.parentElement) {
    if (parent.localName === "details") parent.open = true;
  }
  if (element === port) port.scrollTop = 0;
  else element.scrollIntoView({ block: "start", inline: "nearest", container: "nearest" });
  if (focus) (element.matches("button") ? element : view.element).focus({ preventScroll: true });
  lumine.scrollbars.reveal(port);
}
module.exports = { observe, navigate };
