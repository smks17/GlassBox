"use client";

import { useEffect, useRef, useState } from "react";
import { bootLines } from "@/lib/boot-sequence";
import styles from "./BootSequence.module.css";

const MS_PER_CHAR = 18;

interface Props {
  onDone: () => void;
}

export default function BootSequence({ onDone }: Props) {
  const [shown, setShown] = useState("");
  const doneRef = useRef(false);

  function finish() {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fullText = bootLines.join("\n");

    if (reducedMotion) {
      setTimeout(() => setShown(fullText), 0);
      const timer = setTimeout(finish, 400);
      return () => clearTimeout(timer);
    }

    let visibleCharacters = 0;

    function showNextCharacter() {
      visibleCharacters += 1;
      setShown(fullText.slice(0, visibleCharacters));

      if (visibleCharacters >= fullText.length) {
        clearInterval(interval);
        setTimeout(finish, 300);
      }
    }

    function skipAnimation() {
      clearInterval(interval);
      setShown(fullText);
      finish();
    }

    const interval = setInterval(showNextCharacter, MS_PER_CHAR);
    window.addEventListener("keydown", skipAnimation);
    window.addEventListener("click", skipAnimation);

    return () => {
      clearInterval(interval);
      window.removeEventListener("keydown", skipAnimation);
      window.removeEventListener("click", skipAnimation);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once by design
  }, []);

  return (
    <div className={styles.boot}>
      <pre className={styles.text}>{shown}</pre>
    </div>
  );
}
