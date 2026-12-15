// The Council Model picker: one explicit choice per council, with the fan-out
// cost visible before it is selected. Keyboard arrows move within the radio
// group; no model is called until the person chooses.
import { useRef, type KeyboardEvent } from "react";
import { councilCostLabel, type CouncilPreset } from "./council-model";

export interface CouncilPickerProps {
  presets: readonly CouncilPreset[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function CouncilPicker({ presets, selectedId, onSelect }: CouncilPickerProps) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, presets.findIndex((preset) => preset.id === selectedId));

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % presets.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = (index - 1 + presets.length) % presets.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = presets.length - 1;
    if (next === undefined || !presets[next]) return;
    event.preventDefault();
    onSelect(presets[next].id);
    buttons.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Kerr councils" className="council-picker">
      {presets.map((preset, index) => {
        const selected = preset.id === selectedId;
        const cost = councilCostLabel(preset);
        return (
          <button
            key={preset.id}
            ref={(node) => { buttons.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`${preset.name}: ${cost}`}
            tabIndex={index === selectedIndex ? 0 : -1}
            onClick={() => onSelect(preset.id)}
            onKeyDown={(event) => move(event, index)}
            className={`council-option${selected ? " picked" : ""}`}
          >
            <span>{preset.name}</span>
            <span className="council-cost">{cost}</span>
          </button>
        );
      })}
    </div>
  );
}
