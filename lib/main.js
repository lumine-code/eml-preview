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
    const action = (description, run, enabled = () => true) => ({
      description,
      isAvailable: (event) => {
        const view = viewFor(event);
        return Boolean(view && !view.destroyed && enabled(view, event.target));
      },
      didDispatch: (event) => {
        const view = viewFor(event);
        if (view && enabled(view, event.target)) {
          return view.run(() => run(view, event.target));
        }
      },
    });
    this.subscriptions = new CompositeDisposable(
      lumine.contextMenu.add({
        ".eml-preview": [
          {
            label: "Copy",
            command: "core:copy",
            before: ["core:select-all"],
            shouldDisplay: (event) => !!viewFor(event)?.selectedText(event.target),
          },
        ],
      }),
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
      lumine.commands.add(".eml-preview .eml-body img", {
        "eml-preview:save-image-as": action(
          "Save the displayed image to a chosen location.",
          (view, target) => view.saveAttachments(view.imageFor(target)),
          (view, target) => !!view.imageFor(target),
        ),
      }),
      lumine.commands.add(".eml-preview .eml-file", {
        "eml-preview:open-attachment": action(
          "Open this attachment in the workspace.",
          (view, target) => view.openAttachment(view.attachmentFor(target).file),
          (view, target) => view.attachmentFor(target)?.canOpen,
        ),
        "eml-preview:save-attachment-as": action(
          "Save this attachment to a chosen location.",
          (view, target) => view.saveAttachments(view.attachmentFor(target).file),
          (view, target) => !!view.attachmentFor(target),
        ),
      }),
      lumine.commands.add(".eml-preview", {
        "eml-preview:toggle": action("Close this message preview.", (view) => view.close()),
        "eml-preview:open-source": action("Open the original message in a text editor.", (view) =>
          view.openSource(),
        ),
        "eml-preview:toggle-plain-text": action(
          "Switch between HTML and plain text.",
          (view) => view.toggleText(),
          (v) => v.hasAlternatives(),
        ),
        "eml-preview:toggle-headers": action(
          "Show or hide the original message headers.",
          (view) => view.toggleHeaders(),
          (v) => !!v.message?.raw,
        ),
        "eml-preview:save-all-attachments": action(
          "Save the attached files to a folder.",
          (view) => view.saveAttachments(),
          (v) => !!v.message?.attachments.length,
        ),
        "eml-preview:print": action(
          "Print the displayed message.",
          (view) => view.print(),
          (v) => !!v.message,
        ),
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
