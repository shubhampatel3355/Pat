"use client";

import { useState } from "react";
import { cn } from "./cn";
import { FIELD } from "./field";
import { Icon } from "./icon";

type PasswordFieldProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "className">;

/** A password box with an eye button at its end that shows or hides what's been typed. */
export function PasswordField(props: PasswordFieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <span className="relative flex">
      <input {...props} type={shown ? "text" : "password"} className={cn(FIELD, "pr-11")} />
      <button
        type="button"
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        title={shown ? "Hide password" : "Show password"}
        // Keep the cursor in the box when the eye is clicked or tapped.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => setShown((s) => !s)}
        className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-[14px] border-0 bg-transparent text-muted hover:text-ink"
      >
        <Icon name={shown ? "eyeOff" : "eye"} size={18} />
      </button>
    </span>
  );
}
