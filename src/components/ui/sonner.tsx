"use client"

import { useEffect, useState } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({ position, gap = 8, style, toastOptions, ...props }: ToasterProps) => {
  // No next-themes provider in this app: follow the .dark class ThemeToggle sets on <html>.
  const [dark, setDark] = useState(false)
  const [isDesktop, setIsDesktop] = useState(false)

  useEffect(() => {
    const update = () =>
      setDark(document.documentElement.classList.contains("dark"))
    update()
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => mo.disconnect()
  }, [])

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const update = () => setIsDesktop(mq.matches)
    update()
    mq.addEventListener("change", update)
    return () => mq.removeEventListener("change", update)
  }, [])

  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      position={position ?? (isDesktop ? "top-right" : "top-center")}
      gap={gap}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-[18px] lg:size-5" />
        ),
        info: (
          <InfoIcon className="size-[18px] lg:size-5" />
        ),
        warning: (
          <TriangleAlertIcon className="size-[18px] lg:size-5" />
        ),
        error: (
          <OctagonXIcon className="size-[18px] lg:size-5" />
        ),
        loading: (
          <Loader2Icon className="size-[18px] lg:size-5 animate-spin" />
        ),
      }}
      style={
        {
          "--width": "380px",
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--success-fill)",
          "--success-text": "var(--success)",
          "--info-bg": "var(--info-fill)",
          "--info-text": "var(--info)",
          "--warning-bg": "var(--warning-fill)",
          "--warning-text": "var(--warning)",
          // richColors error defaults (#e60000 on #fff0f0 = 4.34:1) fail AA; app tokens flip with .dark.
          "--error-bg": "var(--destructive-fill)",
          "--error-text": "var(--destructive)",
          "--error-border": "var(--border)",
          "--border-radius": "12px",
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        classNames: {
          toast:
            "cn-toast min-h-12 lg:min-h-[52px] text-sm! p-3! lg:p-4! pr-12! lg:pr-10! shadow-xs! items-center!",
          closeButton:
            "!left-auto !right-2 !top-1/2 !-translate-y-1/2 !transform min-h-11 min-w-11 lg:min-h-8 lg:min-w-8 lg:size-8! border-transparent! bg-transparent! text-current! opacity-70 hover:opacity-100",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
