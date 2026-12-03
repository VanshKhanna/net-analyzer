import { useRef } from "react";
import type { KeyboardEvent } from "react";
import type { Layer } from "../../contracts/types";
import { layerLabels, layerOrder } from "./results";

interface LayerStackProps {
  layer: Layer;
  onSelect: (layer: Layer) => void;
}

export function LayerStack({ layer, onSelect }: LayerStackProps) {
  const buttons = useRef<Partial<Record<Layer, HTMLButtonElement | null>>>({});

  function onKeyDown(event: KeyboardEvent) {
    const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1
      : event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = layerOrder[layerOrder.indexOf(layer) + step];
    if (!next) return;
    onSelect(next);
    buttons.current[next]?.focus();
  }

  return (
    <div className="stack" role="radiogroup" aria-label="Layer" onKeyDown={onKeyDown}>
      {layerOrder.map((key) => (
        <button
          key={key}
          type="button"
          role="radio"
          className={`stack-${key}`}
          aria-checked={key === layer}
          tabIndex={key === layer ? 0 : -1}
          ref={(element) => { buttons.current[key] = element; }}
          onClick={() => onSelect(key)}
        >
          {layerLabels[key]}
        </button>
      ))}
    </div>
  );
}
