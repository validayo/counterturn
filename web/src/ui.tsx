import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";
import { PanelRight } from "lucide-react";

// View state follows the evidence object. Replacing the evidence releases its cache.
const Memory = createContext<Map<string, unknown> | null>(null);
const sessions = new WeakMap<object, Map<string, Map<string, unknown>>>();
export function Session({
  owner,
  children,
  scope = "default",
}: {
  owner: object;
  scope?: string;
  children: ReactNode;
}) {
  let scopes = sessions.get(owner);
  if (!scopes) {
    scopes = new Map();
    sessions.set(owner, scopes);
  }
  let memory = scopes.get(scope);
  if (!memory) {
    memory = new Map();
    scopes.set(scope, memory);
  }
  return <Memory.Provider value={memory}>{children}</Memory.Provider>;
}
export function forget(owner: object) {
  sessions.delete(owner);
}
export function useViewState<T>(name: string, initial: T) {
  const memory = useContext(Memory);
  const state = useState<T>(() =>
    memory?.has(name) ? (memory.get(name) as T) : initial,
  );
  const [value] = state;
  useLayoutEffect(() => {
    memory?.set(name, value);
  }, [memory, name, value]);
  return state;
}
export function InspectorToggle({
  visible,
  toggle,
}: {
  visible: boolean;
  toggle: () => void;
}) {
  return (
    <button
      className="inspectorToggle"
      aria-label="Toggle inspector"
      title="Toggle inspector (I)"
      aria-pressed={visible}
      onClick={toggle}
    >
      <PanelRight />
      Inspector
    </button>
  );
}
export function IconButton({
  label,
  children,
  ...props
}: ComponentProps<"button"> & { label: string }) {
  return (
    <button type="button" title={label} aria-label={label} {...props}>
      {children}
    </button>
  );
}
export function focusWorkspace() {
  requestAnimationFrame(() => {
    const area = document.querySelector<HTMLElement>("#workspace");
    const field = area?.querySelector<HTMLInputElement>(".forkbox input");
    (field ?? area)?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
}
export function useShortcutSettings() {
  const [shortcuts, setShortcuts] = useState(true);
  const dialog = useRef<HTMLDialogElement>(null);
  return { shortcuts, setShortcuts, dialog };
}
export function editing(e: KeyboardEvent) {
  return (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.defaultPrevented ||
    !!document.querySelector("dialog[open]") ||
    (e.target as HTMLElement).matches(
      "input,select,textarea,[contenteditable=true]",
    )
  );
}
