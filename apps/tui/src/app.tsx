/** @jsxImportSource @opentui/react */
// T0 splash screen: proves OpenTUI renders inside SubMigrate. Replaced by the real layout in T1.
import { useKeyboard } from "@opentui/react";

export interface AppProps {
  version: string;
  onQuit: () => void;
}

export function App({ version, onQuit }: AppProps) {
  useKeyboard((key) => {
    if (key.name === "q" || key.name === "escape" || (key.ctrl && key.name === "c")) onQuit();
  });
  return (
    <box style={{ flexDirection: "column", flexGrow: 1, justifyContent: "center", alignItems: "center" }}>
      <box title=" SubMigrate " border borderStyle="rounded" style={{ flexDirection: "column", paddingLeft: 2, paddingRight: 2, width: 60 }}>
        <text fg="#7aa2f7">SubMigrate</text>
        <text>Migrate a codebase to another language, verified.</text>
        <text fg="#808080">terminal app · v{version} · OpenTUI spike (T0)</text>
        <text fg="#808080">press q to quit</text>
      </box>
    </box>
  );
}
