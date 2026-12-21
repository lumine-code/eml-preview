const { CompositeDisposable } = require("lumine");
const path = require("node:path");

const isEml = (file) => typeof file === "string" && path.extname(file).toLowerCase() === ".eml";
const sourceScope = "lumine-text-editor:not([mini])";

function sourceFor(event) {
  const editor = event.target?.closest?.(sourceScope)?.getModel?.();
  return isEml(editor?.getPath()) ? editor : null;
}

module.exports = {
  initialize() {
    this.views ??= new Map();
  },

  activate() {
    const viewFor = (event) => this.views.get(event.target?.closest?.(".eml-preview"));
    const action = (description, method, enabled = () => true) => ({
      description,
      isAvailable: (event) => {
        const view = viewFor(event);
        return Boolean(view && !view.destroyed && enabled(view));
      },
      didDispatch: (event) => {
        const view = viewFor(event);
        if (view && enabled(view)) return view.run(() => view[method]());
      },
    });
    this.subscriptions = new CompositeDisposable(
      lumine.workspace.addPathOpener({
        id: "eml-preview",
        label: "EML Preview",
        canOpen: isEml,
        handlesItem: (item) => this.views.has(item?.getElement?.()),
        open: (filePath, { pane } = {}) =>
          this.create({ filePath }, lumine.workspace.getTextEditorForPath(filePath, { pane })),
      }),
      lumine.commands.add(sourceScope, {
        "eml-preview:toggle": {
          description: "Show or close this message beside its source.",
          isAvailable: (event) => Boolean(sourceFor(event)),
          didDispatch: (event) => {
            const editor = sourceFor(event);
            if (!editor) return;
            const pane = lumine.workspace.paneForItem(editor);
            if (!pane) return;
            for (const view of this.views.values()) {
              const owner = lumine.workspace.paneForItem(view);
              if (
                owner &&
                owner.getContainer() === pane.getContainer() &&
                view.getPath() === editor.getPath()
              )
                return owner.destroyItem(view);
            }
            return lumine.workspace.open(editor.getPath(), {
              opener: "eml-preview",
              pane,
              split: "right",
              activatePane: false,
            });
          },
        },
      }),
      lumine.commands.add(".eml-preview", {
        "eml-preview:toggle": action("Close this message preview.", "close"),
        "eml-preview:open-source": action(
          "Open the original message in a text editor.",
          "openSource",
        ),
        "eml-preview:toggle-plain-text": action(
          "Switch between HTML and plain text.",
          "toggleText",
          (v) => v.hasAlternatives(),
        ),
        "eml-preview:toggle-headers": action(
          "Show or hide the original message headers.",
          "toggleHeaders",
          (v) => !!v.message?.raw,
        ),
        "eml-preview:save-all-attachments": action(
          "Save the attached files to a folder.",
          "saveAll",
          (v) => !!v.message?.attachments.length,
        ),
        "eml-preview:print": action("Print the displayed message.", "print", (v) => !!v.message),
        "core:copy": (event) => viewFor(event)?.copySelection(event),
        "core:select-all": (event) => viewFor(event)?.selectAll(event),
      }),
    );
  },

  create(state, editor) {
    this.initialize();
    const Preview = require("./preview");
    const view = new Preview(state, editor, (options, source) => this.create(options, source));
    this.views.set(view.element, view);
    view.onDidDestroy(() => this.views.delete(view.element));
    return view;
  },

  deserializePreview(state) {
    if (isEml(state.filePath)) return this.create(state);
  },

  provideBackgroundTips() {
    return {
      packageName: "eml-preview",
      tips: ["Open an EML message to read its contents and save its attachments."],
    };
  },

  deactivate() {
    this.subscriptions?.dispose();
    for (const view of this.views?.values() ?? []) view.close();
  },
};
