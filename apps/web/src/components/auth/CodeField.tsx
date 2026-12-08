import { useId, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { role } from "../../theme/theme";
import { fonts, shape } from "../../theme/tokens";

const LENGTH = 6;

/**
 * The 6-digit code from Buddy's email. One real input (so paste, autofill from Mail and screen readers just work)
 * drawn as six cells, like the digits on a set's frequency readout. Calls onComplete when the sixth digit lands.
 */
export function CodeField({ value, onChange, onComplete, disabled, error, label = "6-digit code", autoFocus }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void;
  disabled?: boolean; error?: boolean; label?: string; autoFocus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const set = (raw: string) => {
    const v = raw.replace(/\D/g, "").slice(0, LENGTH);
    onChange(v);
    if (v.length === LENGTH && v !== value) onComplete?.(v);
  };
  return (
    <Box>
      <Typography component="label" htmlFor={id} variant="body2" color="text.secondary" sx={{ display: "block", mb: 0.75 }}>{label}</Typography>
      <Box sx={{ position: "relative" }} onClick={() => input.current?.focus()}>
        <Box aria-hidden sx={{ display: "grid", gridTemplateColumns: `repeat(${LENGTH}, 1fr)`, gap: 1 }}>
          {Array.from({ length: LENGTH }, (_, i) => {
            const active = focused && (i === value.length || (i === LENGTH - 1 && value.length === LENGTH));
            return (
              <Box key={i} sx={{
                height: "3.5rem", display: "grid", placeItems: "center", borderRadius: shape.xs,
                fontFamily: fonts.mono, fontSize: "1.75rem", fontWeight: 500, color: "text.primary",
                bgcolor: role("surfaceContainerLowest"),
                border: "1px solid", borderColor: error ? "error.main" : active ? "primary.main" : role("outline"),
                boxShadow: active ? "0 0 0 1px var(--mui-palette-primary-main)" : "none",
                transition: "border-color 120ms ease, box-shadow 120ms ease",
                opacity: disabled ? 0.6 : 1,
              }}>{value[i] ?? ""}</Box>
            );
          })}
        </Box>
        <Box component="input" ref={input} id={id} value={value} disabled={disabled} autoFocus={autoFocus}
          inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={LENGTH} aria-invalid={error || undefined}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value)}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          sx={{ position: "absolute", inset: 0, width: "100%", opacity: 0, border: 0, fontSize: "1rem", cursor: "text", "&:focus-visible": { outline: "none" } }} />
      </Box>
    </Box>
  );
}
