import { useState } from "react";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import ContentCopyIcon from "@mui/icons-material/ContentCopyOutlined";
import CheckIcon from "@mui/icons-material/Check";

/** Copies a value to the clipboard and briefly confirms with "Copied". */
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* clipboard blocked (insecure context): nothing to do */ }
  };
  return (
    <Tooltip title={copied ? "Copied" : label}>
      <IconButton aria-label={label} onClick={(e) => { e.stopPropagation(); void copy(); }} sx={{ p: 0.25, color: copied ? "success.main" : "text.secondary" }}>
        {copied ? <CheckIcon sx={{ fontSize: "14px" }} /> : <ContentCopyIcon sx={{ fontSize: "14px" }} />}
      </IconButton>
    </Tooltip>
  );
}
