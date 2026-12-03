"use client";

import { useEffect, useRef, useState } from "react";

/** Gap between expiry requests once the deadline is over (clock skew). */
const EXPIRE_RETRY_MS = 2_000;

/**
 * Seconds left until a server deadline (epoch ms), or null when there is
 * none. Once it reaches zero `onExpire` is called, and again every couple of
 * seconds while the deadline is still set: the server clock has the final
 * say, and the first player to ask wins.
 */
export function useDeadline(
  deadline: number | null,
  onExpire: () => Promise<unknown>,
) {
  const [now, setNow] = useState(() => Date.now());
  const lastRequestRef = useRef(0);
  const onExpireRef = useRef(onExpire);
  const secondsLeft =
    deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000));

  useEffect(() => {
    onExpireRef.current = onExpire;
  });

  useEffect(() => {
    if (deadline === null) return;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [deadline]);

  useEffect(() => {
    if (secondsLeft !== 0) return;
    if (Date.now() - lastRequestRef.current < EXPIRE_RETRY_MS) return;

    lastRequestRef.current = Date.now();
    // Another player usually wins the race; the room update arrives anyway.
    onExpireRef.current().catch(() => undefined);
  }, [now, secondsLeft]);

  return secondsLeft;
}
