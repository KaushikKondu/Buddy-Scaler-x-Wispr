import Typography, { type TypographyProps } from "@mui/material/Typography";

/** Small uppercase label above a section or value: M3 label-small in the Expanded face. */
export function Eyebrow({ children, color = "text.secondary", ...rest }: TypographyProps) {
  return <Typography variant="eyebrow" color={color} {...rest}>{children}</Typography>;
}
