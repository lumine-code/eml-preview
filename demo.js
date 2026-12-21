module.exports = {
  version: 1,
  dependencies: [],
  viewport: { width: 940, height: 785 },
  async prepare({ open, state }) {
    state.view = await open("Review.eml");
    await state.view.ready;
  },
  scenes: [
    {
      id: "message",
      file: "demo.png",
      caption: "An email with a survey table, a collapsed reply and an attached file.",
      async run({ state }) {
        state.view.focus();
      },
      ready({ state }) {
        return (
          !!state.view.element.querySelector(".eml-body table") &&
          !!state.view.element.querySelector(".eml-file")
        );
      },
    },
  ],
};
