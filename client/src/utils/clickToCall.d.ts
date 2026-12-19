export function formatPhoneForDial(raw: string): string;

export function registerClickToCallHandlers(handlers?: {
  dial?: (number: string) => Promise<void>;
  open?: () => void;
}): void;

export function unregisterClickToCallHandlers(): void;

export function clickToCall(number: string): Promise<boolean>;
