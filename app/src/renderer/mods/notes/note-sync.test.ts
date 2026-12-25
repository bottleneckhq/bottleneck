import { expect, test, vi } from "vitest";

import { createNoteSync } from "./note-sync";

type Edit = { text: string; previous: string };

function setup(initial = "Old\n") {
  let text = "";
  const pending: { edit: Edit; accept: () => void; reject: (reason: Error) => void }[] = [];
  const save = vi.fn(
    (edit: Edit) => new Promise<void>((accept, reject) => pending.push({ edit, accept, reject })),
  );
  const showProblem = vi.fn();
  const sync = createNoteSync(save, {
    text: () => text,
    setText: (next) => {
      text = next.replace(/\r\n?/g, "\n");
    },
    showProblem,
  });
  sync.receive(initial);
  return {
    sync,
    save,
    showProblem,
    text: () => text,
    type(next: string) {
      text = next;
      return sync.change();
    },
    /** Finishes the oldest save. */
    async finish(reason?: Error) {
      const { accept, reject } = pending.shift()!;
      if (reason) reject(reason);
      else accept();
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}
const conflict = expect.objectContaining({ conflict: true });

test("saves edits one at a time, each over the text saved before it", async () => {
  const { type, save, finish, sync } = setup();
  void type("A");
  void type("AB");
  void type("ABC");
  expect(save.mock.calls).toEqual([[{ text: "A", previous: "Old\n" }]]);
  // The shell reports the saved text before the save itself is answered.
  sync.receive("A");
  await finish();
  expect(save).toHaveBeenLastCalledWith({ text: "ABC", previous: "A" });
  await finish();
  expect(save).toHaveBeenCalledTimes(2);
});

test("shows changes from elsewhere while nothing is unsaved", async () => {
  const { sync, type, text, save, finish, showProblem } = setup("One\r\nTwo");
  expect(text()).toBe("One\nTwo");
  await sync.change();
  expect(save).not.toHaveBeenCalled();
  sync.receive("One\r\nTwo\r\nThree");
  expect(text()).toBe("One\nTwo\nThree");
  void type("Mine");
  expect(save).toHaveBeenCalledWith({ text: "Mine", previous: "One\r\nTwo\r\nThree" });
  await finish();
  sync.receive("Mine and theirs");
  expect(text()).toBe("Mine and theirs");
  expect(showProblem).not.toHaveBeenCalledWith(conflict);
});

test.each(["keepMine", "useLatest"] as const)(
  "asks before overwriting either side when both changed: %s",
  async (choice) => {
    const { sync, type, text, save, finish, showProblem } = setup();
    void type("Mine");
    await finish(new Error("The journal changed"));
    sync.receive("Theirs");
    expect(showProblem).toHaveBeenLastCalledWith(conflict);
    expect(text()).toBe("Mine");
    void type("Mine, more");
    expect(save).toHaveBeenCalledTimes(1);

    void sync[choice]();
    expect(showProblem).toHaveBeenLastCalledWith(null);
    if (choice === "useLatest") expect(text()).toBe("Theirs");
    else expect(save).toHaveBeenLastCalledWith({ text: "Mine, more", previous: "Theirs" });
  },
);

test("keeps the text after a failed save and tries again on the next edit", async () => {
  const { type, text, save, finish, showProblem } = setup();
  void type("A");
  await finish(new Error("Disk full"));
  expect(showProblem).toHaveBeenLastCalledWith({
    conflict: false,
    message: "Could not save your edits: Disk full",
  });
  expect(text()).toBe("A");
  void type("AB");
  expect(save).toHaveBeenLastCalledWith({ text: "AB", previous: "Old\n" });
  await finish();
  expect(showProblem).toHaveBeenLastCalledWith(null);
});
