"use client";

import { useSyncExternalStore } from "react";

export type IndiaClock = {
  date: string;
  hour: number;
};

function getSnapshot(): string {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hourCycle: "h23"
  }).format(now);

  return `${date}|${hour}`;
}

function getServerSnapshot(): string {
  return "";
}

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const interval = window.setInterval(callback, 60_000);
  return () => window.clearInterval(interval);
}

export function useIndiaClock(): IndiaClock | null {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  if (!snapshot) return null;

  const [date, hour] = snapshot.split("|");
  return { date, hour: Number(hour) };
}
