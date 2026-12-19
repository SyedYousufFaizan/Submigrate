/** @jsxImportSource @opentui/react */
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";

let setup: Awaited<ReturnType<typeof testRender>> | undefined;
afterEach(() => {
  setup?.renderer.destroy();
  setup = undefined;
});

test("the start screen renders its title, the no-run hint and the quit hint", async () => {
  setup = await testRender(<App version="9.9.9" onQuit={() => {}} />, { width: 80, height: 24 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  expect(frame).toContain("SubMigrate");
  expect(frame).toContain("v9.9.9");
  expect(frame).toContain("no run selected; use submigrate tui <runId> --replay");
  expect(frame).toContain("press q to quit");
});

test("the start screen can show a different message", async () => {
  setup = await testRender(<App version="1" message="no runs found in runs/" onQuit={() => {}} />, { width: 80, height: 24 });
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("no runs found in runs/");
});

// One renderer per key: an Escape followed at once by another key is read as Alt+key, as in a real terminal.
for (const [name, press] of [
  ["q", (s: NonNullable<typeof setup>) => s.mockInput.pressKey("q")],
  ["Escape", (s: NonNullable<typeof setup>) => s.mockInput.pressEscape()],
  ["Ctrl-C", (s: NonNullable<typeof setup>) => s.mockInput.pressCtrlC()],
] as const) {
  test(name + " calls onQuit", async () => {
    let quits = 0;
    setup = await testRender(<App version="0" onQuit={() => quits++} />, { width: 80, height: 24 });
    await setup.renderOnce();
    press(setup);
    await Bun.sleep(100);
    expect(quits).toBe(1);
  });
}
