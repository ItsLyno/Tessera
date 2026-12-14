import { AlertTriangle, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { DitherLayer } from "../../background";

export const BLUR_SWAP = {
  initial: { opacity: 0, filter: "blur(10px)", y: 6 },
  animate: { opacity: 1, filter: "blur(0px)", y: 0 },
  exit: { opacity: 0, filter: "blur(10px)", y: -6 },
  transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const },
};

export function Scene({ picture, hidden }: { picture: string; hidden: boolean }) {
  return (
    <motion.div className="absolute inset-0" initial={false} animate={{ opacity: hidden ? 0 : 1 }} transition={{ duration: 0.6 }}>
      <AnimatePresence initial={false}>
        <motion.div
          key={picture}
          className="absolute inset-0"
          initial={{ opacity: 0, scale: 1.06 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 1.4, ease: [0.22, 1, 0.36, 1] }}
        >
          <DitherLayer picture={picture} opacity={0.6} className="absolute inset-0" />
        </motion.div>
      </AnimatePresence>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_60%_at_50%_40%,transparent_30%,rgb(0_0_0/0.75))]" />
    </motion.div>
  );
}

export function Dots({ count, index }: { count: number; index: number }) {
  return (
    <div className="flex items-center gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={count} aria-valuenow={index + 1}>
      {Array.from({ length: count }, (_, i) => (
        <motion.span
          key={i}
          className="h-1.5 rounded-full"
          initial={false}
          animate={{ width: i === index ? 20 : 6, backgroundColor: i === index ? "rgb(245 245 245)" : "rgb(245 245 245 / 0.22)" }}
          transition={{ type: "spring", stiffness: 400, damping: 30 }}
        />
      ))}
    </div>
  );
}

export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div role="alert" className="mt-4 flex w-full max-w-[520px] items-start gap-3 rounded-xl border border-bad/30 bg-surface/90 px-4 py-3 text-left text-[13px] text-bad backdrop-blur-md">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <span className="flex-1">{message}</span>
      <button type="button" onClick={onDismiss} aria-label="Закрыть" className="text-muted hover:text-fg">
        <X size={14} />
      </button>
    </div>
  );
}
