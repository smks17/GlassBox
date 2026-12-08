"use client";

import { useState } from "react";
import BootSequence from "@/components/BootSequence";
import Workspace from "@/components/Workspace";

export default function Home() {
  const [booted, setBooted] = useState(false);

  if (!booted) {
    return <BootSequence onDone={() => setBooted(true)} />;
  }
  return <Workspace />;
}
