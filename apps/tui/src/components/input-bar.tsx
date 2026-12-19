/** @jsxImportSource @opentui/react */
// The input bar: a bordered box with a prompt and one line of text. Enter hands the line to onSubmit; the history and the
// text itself live in the InputModel, so the keys that walk the history are handled outside (see app.tsx).
import { useSyncExternalStore } from "react";
import type { InputModel } from "../input-model";
import type { Palette } from "../theme";

export const INPUT_PLACEHOLDER = "type /help for the commands, or /migrate <repo> --to <lang>";

export function InputBar({ model, focused, palette, onSubmit }: { model: InputModel; focused: boolean; palette: Palette; onSubmit: (line: string) => void }) {
  const value = useSyncExternalStore(model.subscribe, model.getSnapshot);
  return (
    <box
      border
      borderStyle="rounded"
      borderColor={focused ? palette.borderFocus : palette.border}
      style={{ height: 3, flexShrink: 0, flexDirection: "row", paddingLeft: 1, paddingRight: 1 }}
    >
      <text fg={focused ? palette.accent : palette.dim} wrapMode="none" style={{ width: 2, flexShrink: 0 }}>
        ›
      </text>
      <input
        value={value}
        focused={focused}
        placeholder={INPUT_PLACEHOLDER}
        textColor={palette.text}
        focusedTextColor={palette.text}
        placeholderColor={palette.dim}
        onInput={(v: string) => model.setValue(v)}
        onSubmit={(v: string) => onSubmit(v)}
        style={{ flexGrow: 1 }}
      />
    </box>
  );
}
