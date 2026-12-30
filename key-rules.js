export function defaultBindingFor(platform) {
  return /^mac/i.test(platform)
    ? { holdCode: "AltRight", holdLabel: "Option راست" }
    : { holdCode: "ControlRight", holdLabel: "Control راست" };
}

export const pickerText = {
  instruction: "زبان صفحه‌کلید را روی انگلیسی بگذار و یک حرف از A تا Z را بزن. بعد از ذخیره می‌توانی به فارسی برگردی.",
  english: "اول زبان صفحه‌کلید را به انگلیسی تغییر بده، بعد همان کلید را دوباره بزن.",
  reserved: "این کلید برای عملکرد Chrome یا سیستم‌عامل رزرو شده است. کلید دیگری انتخاب کن.",
  combination: "فقط یک کلید بزن.",
  letter: "یک حرف انگلیسی از A تا Z انتخاب کن.",
};

const letterCode = /^Key[A-Z]$/;
const latinLetter = /^[A-Za-z]$/;
const reservedCode = /^(Tab|Escape|Enter|NumpadEnter|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow\w+|F\d+|Alt\w+|Control\w+|Meta\w+|Shift\w+|CapsLock|NumLock|ScrollLock|Fn\w*|Globe|ContextMenu|PrintScreen|Pause|Media\w+|Audio\w+|Browser\w+|Launch\w+|Power|Sleep|WakeUp)$/;

export function storedHoldKey(saved, fallback) {
  if (letterCode.test(saved.holdCode) && latinLetter.test(saved.holdLabel)) {
    return { holdCode: saved.holdCode, holdLabel: saved.holdLabel.toUpperCase() };
  }
  return fallback;
}

export function classifyKey(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    const isSelfModifier = reservedCode.test(event.code) &&
      (event.code.startsWith(event.key) || (event.code === "AltRight" && event.key === "AltGraph"));
    return isSelfModifier
      ? { error: "reserved" }
      : { error: "combination" };
  }
  if (reservedCode.test(event.code) || event.code === "Unidentified" || !event.code) {
    return { error: "reserved" };
  }
  if (event.isComposing || event.key === "Dead" || /[^\u0000-\u007f]/u.test(event.key)) {
    return { error: "english" };
  }
  if (!letterCode.test(event.code) || !latinLetter.test(event.key)) return { error: "letter" };
  return { holdCode: event.code, holdLabel: event.key.toUpperCase() };
}
