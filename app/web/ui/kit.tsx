import { Dialog as RDialog, DropdownMenu, Popover, Switch as RSwitch, Tooltip } from "radix-ui";
import { CircleAlert, Info, LoaderCircle, Search, TriangleAlert, X } from "lucide-react";
import { useId, type ButtonHTMLAttributes, type CSSProperties, type FormEvent, type InputHTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { Severity } from "../../shared/domain.ts";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

export type Tone = "crit" | "warn" | "ok" | "info" | "off" | "run" | "plain";
export const severityTone = (s: string | null | undefined): Tone => (s === "CRIT" ? "crit" : s === "WARN" ? "warn" : "info");
export const SEVERITY_NAME: Record<Severity, string> = { CRIT: "Critical", WARN: "Warning", INFO: "Info" };

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "danger" | "quiet" | undefined; small?: boolean | undefined; icon?: ReactNode; busy?: boolean | undefined };
export function Button({ kind, small, icon, busy, children, className, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx("btn", kind, small && "small", !children && "icon", className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <LoaderCircle className="spin" /> : icon}
      {children}
    </button>
  );
}

export function Tip({ text, children, side = "top" }: { text: ReactNode; children: ReactElement; side?: "top" | "right" | "bottom" | "left" }) {
  if (!text) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal><Tooltip.Content className="tip" side={side} sideOffset={6} collisionPadding={12}>{text}</Tooltip.Content></Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function IconButton({ label, children, ...rest }: ButtonProps & { label: string }) {
  return <Tip text={label}><Button aria-label={label} kind="quiet" icon={children} {...rest} /></Tip>;
}

export const Dot = ({ tone }: { tone: Tone }) => <span className={cx("dot", tone)} aria-hidden />;
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="row nowrap" style={{ gap: 7 }}><Dot tone={tone} />{children}</span>;
}
export const Tag = ({ tone, children }: { tone?: Tone | undefined; children: ReactNode }) => <span className={cx("tag", tone)}>{children}</span>;

export function Meter({ value, tone, label }: { value: number; tone?: Tone | undefined; label?: string }) {
  return <div className={cx("meter", tone)} role="img" aria-label={label ?? `${Math.round(value)}%`}><span style={{ inlineSize: `${Math.min(100, Math.max(0, value))}%` }} /></div>;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange(v: boolean): void; label: string; disabled?: boolean | undefined }) {
  return <RSwitch.Root className="switch" checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled ?? false}><RSwitch.Thumb asChild><span /></RSwitch.Thumb></RSwitch.Root>;
}

export function Segmented<const O extends readonly (readonly [string, ReactNode])[]>({ value, onChange, options, label }: { value: string; onChange(v: O[number][0]): void; options: O; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}

export function Field({ label, help, error, children }: { label: string; help?: ReactNode; error?: string | null | undefined; children(id: string): ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="error" role="alert">{error}</span> : help ? <span className="help">{help}</span> : null}
    </div>
  );
}
export function TextField({ label, help, error, onValue, mono, ...rest }: { label: string; help?: ReactNode; error?: string | null | undefined; mono?: boolean; onValue(v: string): void } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  return <Field label={label} help={help} error={error}>{(id) => <input id={id} className={cx("input", mono && "mono")} aria-invalid={error ? true : undefined} spellCheck={false} autoComplete="off" onChange={(e) => onValue(e.target.value)} {...rest} />}</Field>;
}
export function SelectField({ label, help, value, onValue, options, disabled }: { label: string; help?: ReactNode; value: string; onValue(v: string): void; options: readonly (readonly [string, string])[]; disabled?: boolean }) {
  return (
    <Field label={label} help={help}>
      {(id) => <select id={id} className="input" value={value} disabled={disabled} onChange={(e) => onValue(e.target.value)}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>}
    </Field>
  );
}
export function Check({ checked, onChange, children, help }: { checked: boolean; onChange(v: boolean): void; children: ReactNode; help?: ReactNode }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{children}{help && <span className="muted small" style={{ display: "block" }}>{help}</span>}</span></label>;
}
export function SearchBox({ value, onChange, placeholder, width = 220 }: { value: string; onChange(v: string): void; placeholder: string; width?: number }) {
  return <div className="searchbox" style={{ inlineSize: width, maxInlineSize: "100%" }}><Search /><input className="input" type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} /></div>;
}

export function Dialog({ title, about, onClose, wide, children }: { title: string; about?: ReactNode; onClose(): void; wide?: boolean; children: ReactNode }) {
  return (
    <RDialog.Root open onOpenChange={(o) => { if (!o) onClose(); }}>
      <RDialog.Portal>
        <RDialog.Overlay className="overlay" />
        <RDialog.Content className={cx("dialog", wide && "wide")} {...(about ? {} : { "aria-describedby": undefined })}>
          <div className="head">
            <div><RDialog.Title asChild><h2>{title}</h2></RDialog.Title>{about && <RDialog.Description asChild><p>{about}</p></RDialog.Description>}</div>
            <RDialog.Close asChild><Button kind="quiet" small icon={<X />} aria-label="Close" /></RDialog.Close>
          </div>
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** A dialog that holds one form: body, error and the two buttons. */
export function FormDialog({ title, about, submit, busy, error, danger, wide, disabled, left, onSubmit, onClose, children }: {
  title: string; about?: ReactNode; submit: string; busy: boolean; error?: string | null | undefined; danger?: boolean; wide?: boolean; disabled?: boolean; left?: ReactNode; onSubmit(): void; onClose(): void; children?: ReactNode;
}) {
  return (
    <Dialog title={title} about={about} onClose={onClose} {...(wide ? { wide } : {})}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>
        {(children || error) && <div className="body fields">{children}{error && <Notice tone="crit">{error}</Notice>}</div>}
        <div className="foot">{left}<span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" kind={danger ? "danger" : "primary"} busy={busy} disabled={disabled}>{submit}</Button></div>
      </form>
    </Dialog>
  );
}

/** A thing on the page, opened in place: what it is, its facts, and what can be done to it. */
export function Pop({ trigger, title, about, children, foot, open, onOpenChange }: { trigger: ReactElement; title: ReactNode; about?: ReactNode; children?: ReactNode; foot?: ReactNode; open: boolean; onOpenChange(o: boolean): void }) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="pop" sideOffset={10} collisionPadding={16}>
          <div className="head"><h2>{title}</h2>{about && <p>{about}</p>}</div>
          {children ? <div className="body">{children}</div> : <div className="body" />}
          {foot && <div className="foot">{foot}</div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Menu({ trigger, children, align = "end" }: { trigger: ReactElement; children: ReactNode; align?: "start" | "end" }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="menu" align={align} sideOffset={6} collisionPadding={12}>{children}</DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function MenuItem({ icon, children, onSelect, danger, disabled, after }: { icon?: ReactNode; children: ReactNode; onSelect(): void; danger?: boolean; disabled?: boolean | undefined; after?: ReactNode }) {
  return <DropdownMenu.Item className={cx("item", danger && "danger")} disabled={disabled ?? false} onSelect={onSelect}>{icon}<span className="grow truncate">{children}</span>{after}</DropdownMenu.Item>;
}
export const MenuSeparator = () => <DropdownMenu.Separator className="sep" />;
export const MenuTitle = ({ children }: { children: ReactNode }) => <DropdownMenu.Label className="title">{children}</DropdownMenu.Label>;

export function Notice({ tone, children, action }: { tone?: "warn" | "crit"; children: ReactNode; action?: ReactNode }) {
  return <div className={cx("notice", tone)} role={tone === "crit" ? "alert" : undefined}>{tone === "crit" ? <CircleAlert /> : tone === "warn" ? <TriangleAlert /> : <Info />}<div className="grow">{children}</div>{action}</div>;
}
export function Empty({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2>{typeof children === "string" ? <p>{children}</p> : children}{actions && <div className="actions">{actions}</div>}</div>;
}
export const Skeleton = ({ h = 16, w = "100%", style }: { h?: number; w?: number | string; style?: CSSProperties }) => <div className="skeleton" style={{ blockSize: h, inlineSize: w, ...style }} />;
export function SkeletonRows({ n = 8, h = 20 }: { n?: number; h?: number }) {
  return <div className="stack" style={{ padding: 20, gap: 18 }} aria-busy>{Array.from({ length: n }, (_, i) => <Skeleton key={i} h={h} w={`${94 - ((i * 17) % 38)}%`} />)}</div>;
}

export function Panel({ title, about, actions, children, foot, flush }: { title?: ReactNode; about?: ReactNode; actions?: ReactNode; children: ReactNode; foot?: ReactNode; flush?: boolean }) {
  return (
    <section className="panel">
      {(title || actions) && <div className="head"><div><h2>{title}</h2>{about && <p className="muted small">{about}</p>}</div>{actions && <div className="row">{actions}</div>}</div>}
      {flush ? children : <div className="body">{children}</div>}
      {foot && <div className="foot">{foot}</div>}
    </section>
  );
}
