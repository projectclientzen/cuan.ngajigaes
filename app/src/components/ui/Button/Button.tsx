import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Button.module.css";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> {
  variant?: "primary" | "secondary" | "link";
  size?: "md" | "small";
  tone?: "default" | "danger";
  icon?: ReactNode;
  iconAfter?: ReactNode;
  /** Bila diisi, dirender sebagai tautan internal. */
  href?: string;
  /** Selebar wadah (tombol form/dialog). */
  wide?: boolean;
  className?: string;
}

/** Tombol: tinggi visual 41 px (32 px small), target sentuh minimal 44 px di ponsel. */
export function Button({
  variant = "secondary",
  size = "md",
  tone = "default",
  icon,
  iconAfter,
  href,
  wide = false,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = [
    styles.btn,
    styles[variant],
    size === "small" ? styles.small : "",
    tone === "danger" ? styles.danger : "",
    wide ? styles.wide : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const inner = (
    <>
      {icon}
      {children}
      {iconAfter}
    </>
  );
  if (href && !rest.disabled) {
    return (
      <Link href={href} className={cls}>
        {inner}
      </Link>
    );
  }
  return (
    <button type={type} className={cls} {...rest}>
      {inner}
    </button>
  );
}
