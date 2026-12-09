"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { Stepper } from "@/components/auth/stepper";
import { OptInSwitch } from "@/components/auth/opt-in-switch";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand/logo";
import { completeConsumerOnboarding, recordLegalAcceptance } from "@/features/identity/actions";
import { PENDING_LEGAL_ACCEPTANCE_STORAGE_KEY } from "@/features/identity/consents";
import {
  CityPicker,
  useCityPicker,
  type CityPickerState,
} from "@/features/identity/components/city-picker";

// Welcome, city, notifications. There was a fourth, "What do you love?", whose
// picks were never sent anywhere: the completion action takes a city and a push
// choice, and no table has a column for interests. Asking a question and
// discarding the answer is collecting data for a purpose that does not exist
// (RA 10173, purpose limitation), so the step was removed rather than left as
// decoration. If interests are ever wanted, they arrive with a column and a
// writer, in that order.
const STEP_COUNT = 3;

/**
 * Was the sign-up checkbox ticked in this tab? /signup leaves a marker in
 * sessionStorage before it hands the browser to Google or Facebook, because an
 * OAuth sign-up has nowhere else to carry it. Guarded: storage can be disabled,
 * and "no" is the right answer when it cannot be read.
 */
function hasPendingLegalAcceptance(): boolean {
  try {
    return window.sessionStorage.getItem(PENDING_LEGAL_ACCEPTANCE_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

function clearPendingLegalAcceptance(): void {
  try {
    window.sessionStorage.removeItem(PENDING_LEGAL_ACCEPTANCE_STORAGE_KEY);
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

const VALUE_PROPS: { title: string; body: string; className: string }[] = [
  { title: "Earn", body: "Points on every visit", className: "text-primary" },
  { title: "Collect", body: "Stamps toward free stuff", className: "text-tertiary" },
  { title: "Redeem", body: "Real rewards nearby", className: "text-secondary" },
];

function WelcomeStep() {
  return (
    <div className="flex flex-col items-center gap-8 py-2 text-center">
      <div className="flex flex-col gap-2">
        <h1 className="text-headline-s text-on-surface">Welcome to Giya</h1>
        <p className="text-body-m text-on-surface-variant">
          A few quick steps and you are ready to start earning.
        </p>
      </div>
      <div className="grid w-full grid-cols-3 gap-3">
        {VALUE_PROPS.map((item) => (
          <div key={item.title} className="flex flex-col items-center gap-2">
            <Logo variant="stamp" className={item.className} />
            <span className="text-label-l text-on-surface">{item.title}</span>
            <span className="text-body-s text-on-surface-variant">{item.body}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// Heading plus the shared picker. Everything that used to live here - the
// ref_cities read, the search field, the roving-focus list and the arrow-key
// handler - is now src/features/identity/components/city-picker.tsx, so
// /profile/edit uses the same control rather than a second copy of it.
function CityStep({
  picker,
  selected,
  onSelect,
}: {
  picker: CityPickerState;
  selected: string | null;
  onSelect: (city: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <h2 className="text-headline-s text-on-surface">What city are you in?</h2>
        <p className="text-body-m text-on-surface-variant">
          We will show you deals nearby first.
        </p>
      </div>
      <CityPicker state={picker} value={selected} onChange={onSelect} />
    </div>
  );
}

function NotificationsStep({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <h2 className="text-headline-s text-on-surface">Stay in the loop</h2>
        <p className="text-body-m text-on-surface-variant">
          Get a nudge when a reward is ready or a deal opens up nearby. You can turn this off
          anytime in settings.
        </p>
      </div>
      <div className="flex items-center justify-between gap-4 rounded-md3-md border border-outline-variant bg-surface p-4">
        <div className="flex flex-col gap-1">
          <span className="text-label-l text-on-surface">Push notifications</span>
          <span className="text-body-s text-on-surface-variant">
            Reward alerts and nearby deals
          </span>
        </div>
        <OptInSwitch checked={checked} onChange={onChange} label="Push notifications" />
      </div>
    </div>
  );
}

export default function OnboardingPage() {
  const router = useRouter();
  const reduce = useReducedMotion();

  const [step, setStep] = React.useState(0);
  const [direction, setDirection] = React.useState<1 | -1>(1);
  const [city, setCity] = React.useState<string | null>(null);
  const [notifications, setNotifications] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  // Held HERE, not inside the city step, and this component is the reason: the
  // step is mounted only while `step === 1`, so state living inside it is thrown
  // away every time somebody moves to the next step and back. The ref_cities read
  // would repeat, the list would flash its empty state on the way back, and the
  // typed search would be gone.
  const cityPicker = useCityPicker();

  const canContinue = step !== 1 || city !== null;

  // This is the first signed-in page a new consumer reaches, so it is where a
  // sign-up tick becomes a `user_consents` row on the two paths that had no
  // session to write it with: an emailed confirmation link and OAuth.
  //
  // Fire-and-forget, and it never touches the wizard's own state: a consent
  // record that could not be written is not a reason to stop somebody picking a
  // city. The marker is cleared only on success so a failed write is retried on
  // the next visit. `confirmedInBrowser: false` is still sent - the server then
  // decides from what sign-up stamped on the account, and writes nothing for an
  // account that never met the checkbox.
  React.useEffect(() => {
    const confirmedInBrowser = hasPendingLegalAcceptance();
    recordLegalAcceptance({ confirmedInBrowser })
      .then((result) => {
        if (result.ok) clearPendingLegalAcceptance();
      })
      .catch((thrown: unknown) => {
        console.error("[identity] legal acceptance threw during onboarding", thrown);
      });
  }, []);

  async function finish() {
    // Guards against Finish/Skip firing the completion RPC twice (same
    // fast double click/tap race as the business registration flow).
    if (pending) return;
    setPending(true);
    const result = await completeConsumerOnboarding({ cityName: city, pushEnabled: notifications });
    setPending(false);
    if (!result.ok) {
      // This used to navigate to /home anyway ("onboarding is non-blocking").
      // It cannot anymore: the consumer layout now redirects anyone whose
      // profiles.onboarded_at is still null straight back here, so pushing
      // forward on a failed save would bounce the user to a freshly reset
      // wizard with the error already gone. Staying put keeps the message on
      // screen and lets them retry.
      setError(result.message);
      return;
    }
    router.push("/home");
  }

  function goNext() {
    if (step === STEP_COUNT - 1) {
      void finish();
      return;
    }
    setDirection(1);
    setStep((s) => s + 1);
  }

  function goBack() {
    setDirection(-1);
    setStep((s) => Math.max(0, s - 1));
  }

  async function handleSkip() {
    // Same double-submit guard as finish(): idempotent-ish either way, but
    // this keeps behavior consistent and rate-safe.
    if (pending) return;
    setPending(true);
    // CRITICAL: this call is now unconditional. It used to be skipped when no
    // city had been picked, which left profiles.onboarded_at null - and the
    // consumer layout's gate reads exactly that column to decide whether to
    // send someone here. Skipping without stamping would therefore mean
    // "Skip for now" pushes to /home, the layout sees a null stamp and
    // redirects back to /onboarding, forever. The action already tolerates a
    // null city (it resolves to a null city_id and still succeeds), so
    // "skipped" is recorded as a completed-with-no-answers onboarding.
    const result = await completeConsumerOnboarding({
      cityName: city,
      pushEnabled: notifications,
    });
    setPending(false);
    if (!result.ok) {
      // Same reasoning as finish(): a failed stamp means the gate will bounce
      // them straight back, so stay here and show why.
      setError(result.message);
      return;
    }
    router.push("/home");
  }

  // Entrance-only animation: exit animations under AnimatePresence mode="wait"
  // deadlocked in production (old step never unmounted, next step never
  // mounted), so each step slides in on mount and the old one unmounts
  // instantly. Reduced motion collapses to no movement.
  const stepMotion = reduce
    ? { initial: false as const }
    : {
        initial: { x: direction > 0 ? 24 : -24, opacity: 0 },
        animate: { x: 0, opacity: 1 },
      };

  return (
    <div className="flex w-full max-w-md flex-col gap-6">
      <div className="flex items-center justify-between gap-4">
        <Stepper steps={STEP_COUNT} activeIndex={step} />
        <button
          type="button"
          onClick={handleSkip}
          disabled={pending}
          className="flex h-12 shrink-0 items-center rounded-md3-sm px-3 text-label-l text-on-surface-variant outline-none transition-colors duration-200 ease-standard hover:text-on-surface focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-40"
        >
          Skip for now
        </button>
      </div>

      <div className="relative overflow-hidden">
          <motion.div
            key={step}
            {...stepMotion}
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 30 }}
            className="flex flex-col gap-6"
          >
            {step === 0 && <WelcomeStep />}
            {step === 1 && (
              <CityStep picker={cityPicker} selected={city} onSelect={setCity} />
            )}
            {step === 2 && (
              <NotificationsStep checked={notifications} onChange={setNotifications} />
            )}
          </motion.div>
      </div>

      {error ? (
        <p role="alert" className="text-body-s text-error">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        {step > 0 && (
          <Button type="button" variant="text" size="touch" onClick={goBack}>
            Back
          </Button>
        )}
        <Button
          type="button"
          variant="filled"
          size="touch"
          className="flex-1"
          disabled={!canContinue || pending}
          onClick={goNext}
        >
          {step === STEP_COUNT - 1 ? "Finish" : "Continue"}
        </Button>
      </div>
    </div>
  );
}
