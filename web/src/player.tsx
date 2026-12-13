import { useEffect, useState } from "react";
import { Play, Pause, RotateCcw, StepBack, StepForward } from "lucide-react";
import { stamp } from "./data";
import { editing, useViewState, IconButton } from "./ui";
export function usePlayer(
  end: number,
  initial: number,
  step: (d: number) => number,
) {
  const [time, T] = useViewState("time", initial),
    [playing, P] = useState(false),
    [rate, R] = useViewState("speed", 1);
  function seek(t: number) {
    P(false);
    T(Math.min(end, Math.max(0, t)));
  }
  function play() {
    if (time >= end) T(0);
    P(!playing);
  }
  useEffect(() => {
    if (!playing) return;
    let last = performance.now(),
      frame = 0;
    function update(now: number) {
      const dt = Math.max(0, now - last);
      last = now;
      T((t) => Math.min(end, t + dt * 0.02 * rate));
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [playing, rate, end]);
  useEffect(() => {
    if (time >= end) P(false);
  }, [time, end]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (editing(e)) return;
      if (
        (e.key.toLowerCase() === "k" &&
          !document.querySelector("[data-shortcuts=off]")) ||
        (e.key === " " &&
          !(e.target as HTMLElement).closest("button,[role=button],summary"))
      ) {
        e.preventDefault();
        if (!e.repeat) play();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        seek(step(e.key === "ArrowLeft" ? -1 : 1));
      else if (e.key === "Home" || e.key === "End")
        seek(e.key === "Home" ? 0 : end);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const transport = (
    <div className="transport" role="group" aria-label="Playback">
      <span className="playstate">
        {playing
          ? "Playing"
          : time >= end
            ? "Complete"
            : time === 0
              ? "Ready"
              : "Paused"}
      </span>
      <IconButton label="Reset" onClick={() => seek(0)}>
        <RotateCcw />
      </IconButton>
      <IconButton label="Previous event" onClick={() => seek(step(-1))}>
        <StepBack />
      </IconButton>
      <IconButton
        label={playing ? "Pause" : "Play"}
        className="play"
        onClick={play}
      >
        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </IconButton>
      <IconButton label="Next event" onClick={() => seek(step(1))}>
        <StepForward />
      </IconButton>
      <select
        aria-label="Playback speed"
        title="1× plays 20 ms per second"
        value={rate}
        onChange={(e) => R(+e.target.value)}
      >
        {[0.25, 0.5, 1, 2, 4, 8].map((i) => (
          <option key={i} value={i}>
            {i}×
          </option>
        ))}
      </select>
      <code>
        {stamp(time)} <span>/ {stamp(end)}</span>
      </code>
    </div>
  );
  const slider = (
    <input
      aria-label="Execution time"
      type="range"
      min={0}
      max={end}
      step="any"
      value={time}
      aria-valuetext={stamp(time)}
      onChange={(e) => seek(+e.target.value)}
    />
  );
  return { time, playing, seek, transport, slider };
}
export function nearest(times: number[], t: number, d: number, end: number) {
  return d < 0
    ? (times.findLast((v) => v < t) ?? 0)
    : (times.find((v) => v > t) ?? end);
}
