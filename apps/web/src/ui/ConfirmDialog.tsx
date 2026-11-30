import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import type { ReactNode } from "react";

/** A yes/no question before a consequential action. The confirm button names the action, never just "OK". */
export function ConfirmDialog({ open, title, body, confirmLabel, tone = "primary", onConfirm, onClose }: {
  open: boolean; title: string; body: ReactNode; confirmLabel: string; tone?: "primary" | "error";
  onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} maxWidth={false} fullWidth slotProps={{ paper: { sx: { width: "min(28rem, calc(100% - 2rem))" } } }}>
      <DialogTitle variant="h3">{title}</DialogTitle>
      <DialogContent><Typography color="text.secondary" component="div">{body}</Typography></DialogContent>
      <DialogActions>
        <Button onClick={onClose} variant="text">Cancel</Button>
        <Button variant="contained" color={tone} onClick={() => { onConfirm(); onClose(); }} autoFocus>{confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
