import { toast } from "../ui/toast.tsx";

/** Over plain HTTP the clipboard API is missing, and that is how an internal server is often reached. */
export async function copy(text: string, said = "Copied") {
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(text);
    else {
      const t = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
      t.style.cssText = "position:fixed;opacity:0";
      (document.querySelector("[role=dialog]") ?? document.body).append(t);
      t.select();
      const ok = document.execCommand("copy");
      t.remove();
      if (!ok) throw new Error("refused");
    }
    toast.done(said);
  } catch {
    toast.failed("The browser did not allow copying. Select the text instead.");
  }
}
