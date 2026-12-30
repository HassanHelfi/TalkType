import { activeLanguages, dictationLanguage, downloadModel, installedModels, languages, removeModel } from "./models.js";

let current;
let modelJob;
// The recognizer outlives a dictation, so the next one starts without loading the model again.
let recognizer;
const recognizerIdleMs = 3 * 60 * 1000;
const resultTimeoutMs = 30 * 1000;

function dropRecognizer() {
  if (!recognizer) return;
  clearTimeout(recognizer.idleTimer);
  recognizer.worker.terminate();
  recognizer = null;
}

function idleRecognizer() {
  if (!recognizer) return;
  clearTimeout(recognizer.idleTimer);
  recognizer.idleTimer = setTimeout(dropRecognizer, recognizerIdleMs);
}

function useRecognizer(language) {
  if (recognizer?.language !== language) {
    dropRecognizer();
    const worker = new Worker("recognizer.js", { type: "module" });
    recognizer = { worker, language };
    worker.onmessage = ({ data }) => {
      if (recognizer?.worker === worker) receive(data);
    };
    worker.onerror = error => {
      if (recognizer?.worker !== worker) return;
      if (current?.worker === worker) fail(current, new Error(error.message));
      else dropRecognizer();
    };
  }
  clearTimeout(recognizer.idleTimer);
  return recognizer.worker;
}

function receive(data) {
  if (data.type === "error") {
    if (current?.worker) fail(current, new Error("Recognizer stopped."), "تبدیل گفتار انجام نشد.");
    else dropRecognizer();
    return;
  }
  const session = current;
  if (!session || session.target.key !== data.id) return;
  if (data.type === "preview") {
    notify(session, "preview", data.text, { committed: data.committed });
  } else if (data.type === "result" && dispose(session)) {
    notify(session, "result", data.text, { advance: session.advance });
  }
}

function reportModels(error) {
  void chrome.runtime.sendMessage({
    to: "model-popup",
    error,
    job: modelJob ? { ...modelJob } : null,
  }).catch(() => {});
}

function describeModelError(cause, command) {
  if (command === "remove-model") {
    return "حذف مدل انجام نشد. دوباره تلاش کن.";
  }
  if (cause?.code === "timeout") {
    return "زمان دانلود تمام شد. اتصال اینترنت را بررسی کن و دوباره امتحان کن.";
  }
  if (cause?.code === "network") {
    return "اتصال اینترنت قطع شد یا قابل دسترس نیست. دوباره تلاش کن.";
  }
  if (cause?.code === "quota" || cause?.name === "QuotaExceededError") {
    return "فضای ذخیره‌سازی مرورگر کافی نیست.";
  }
  if (cause?.code === "integrity") {
    return "فایل دریافت‌شده معتبر نبود. دوباره دانلود کن.";
  }
  if (cause?.code === "http") {
    return "سرور مدل در دسترس نبود. چند لحظه بعد دوباره امتحان کن.";
  }
  return "مدل آماده نشد. اینترنت و فضای ذخیره‌سازی را بررسی کن.";
}

async function changeModels(command, language) {
  let error;
  try {
    if (command === "download-model") {
      await downloadModel(language, percent => {
        modelJob.percent = percent;
        reportModels();
      });
    } else {
      if (current && (recognizer?.language === language || current.language === language)) {
        fail(current, new Error("Model removed during dictation."));
      }
      if (recognizer?.language === language) dropRecognizer();
      await removeModel(language);
    }
  } catch (cause) {
    console.error(cause);
    error = describeModelError(cause, command);
  } finally {
    modelJob = null;
    if (!error) {
      void chrome.runtime.sendMessage({ to: "background", command: "models-changed" }).catch(() => {});
    }
    reportModels(error);
  }
}

function notify(session, state, text, details = {}) {
  void chrome.runtime.sendMessage({
    to: "background", target: session.target, state, text, ...details,
  }).catch(console.error);
}

function releaseAudio(session) {
  session.stream?.getTracks().forEach(track => track.stop());
  session.node?.disconnect();
  session.source?.disconnect();
  if (session.context && session.context.state !== "closed") {
    void session.context.close().catch(console.error);
  }
  clearTimeout(session.timer);
}

function dispose(session) {
  if (current !== session) return false;
  current = null;
  releaseAudio(session);
  session.worker?.postMessage({ type: "cancel", id: session.target.key });
  idleRecognizer();
  return true;
}

function describeAudioError(error, fallback) {
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return { text: "دسترسی میکروفون را فعال کن و دوباره دیکته را شروع کن.", needsPermission: true };
  }
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return { text: "میکروفونی پیدا نشد. اتصال دستگاه را بررسی کن." };
  }
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return { text: "میکروفون توسط برنامهٔ دیگری اشغال است یا قابل دسترسی نیست." };
  }
  if (error?.name === "AbortError") {
    return { text: "راه‌اندازی میکروفون متوقف شد. دوباره امتحان کن." };
  }
  return { text: fallback };
}

function fail(session, error, message = "ضبط یا تبدیل صدا انجام نشد. دوباره تلاش کن.") {
  if (!dispose(session)) return;
  dropRecognizer();
  console.error(error);
  const { text, needsPermission } = describeAudioError(error, message);
  notify(session, "error", text, needsPermission ? { needsPermission: true } : {});
}

async function start(session) {
  notify(session, "loading", "آماده‌سازی…");
  try {
    const installed = await installedModels();
    const language = dictationLanguage(installed, session.languageSettings);
    if (!language) {
      const message = !installed.length ? "از پنجرهٔ TalkType یک مدل زبان دانلود کن."
        : !activeLanguages(installed, session.languageSettings).length ? "در بخش مدل‌های زبان، یک زبان فعال کن."
        : "در پنجرهٔ TalkType زبان دیکته را انتخاب کن.";
      if (dispose(session)) notify(session, "error", message);
      return;
    }
    if (current !== session) return;
    session.language = language;
    if (modelJob?.command === "remove-model" && modelJob.language === language) {
      if (dispose(session)) notify(session, "error", "مدل زبان در حال تغییر است. چند لحظه صبر کن.");
      return;
    }
    // Loading the model while Chrome opens the microphone shortens the first start.
    session.worker = useRecognizer(language);
    session.worker.postMessage({ type: "start", id: session.target.key, language });
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (current !== session || (modelJob?.command === "remove-model" && modelJob.language === language)) {
      stream.getTracks().forEach(track => track.stop());
      if (current === session && dispose(session)) {
        notify(session, "error", "مدل زبان در حال تغییر است. چند لحظه صبر کن.");
      }
      return;
    }
    session.stream = stream;
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        // Speech captured before the microphone went away is still worth finishing.
        if (session.state === "recording") stop(session, false);
        else if (session.state === "loading") fail(session, new Error("Microphone disconnected."));
      });
    }

    const context = new AudioContext({ sampleRate: 16000 });
    session.context = context;
    await context.audioWorklet.addModule("pcm-worklet.js");
    if (current !== session) return;

    session.source = context.createMediaStreamSource(stream);
    session.node = new AudioWorkletNode(context, "dictation-pcm", {
      channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1],
    });
    session.node.onprocessorerror = () => fail(session, new Error("AudioWorklet stopped."));
    session.node.port.onmessage = ({ data }) => {
      if (current !== session) return;
      if (data.type === "pcm" && !session.audioFinished) {
        session.worker.postMessage({ ...data, id: session.target.key }, [data.samples.buffer]);
      } else if (data.type === "flushed") {
        finishAudio(session);
      }
    };
    session.source.connect(session.node).connect(context.destination);
    session.timer = setTimeout(() => fail(session, new Error("AudioContext did not start.")), 4000);
    await context.resume();
    if (current !== session) return;
    clearTimeout(session.timer);
    session.state = "recording";
    notify(session, "recording", "در حال ضبط", { language: { code: language, label: languages[language].label } });
  } catch (error) {
    fail(session, error);
  }
}

function finishAudio(session) {
  if (current !== session || session.audioFinished) return;
  session.audioFinished = true;
  releaseAudio(session);
  session.worker.postMessage({ type: "stop", id: session.target.key });
  awaitResult(session);
}

function awaitResult(session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => fail(session, new Error("Recognizer did not answer.")), resultTimeoutMs);
}

function stop(session, advance) {
  session.advance = advance;
  if (session.state === "loading") {
    if (dispose(session)) notify(session, "result", "", { advance });
    return;
  }
  if (session.state !== "recording") return;
  session.state = "processing";
  notify(session, "processing", "نهایی‌کردن متن…");
  session.node.port.postMessage("flush");
  session.timer = setTimeout(() => finishAudio(session), 400);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== "audio" || sender.id !== chrome.runtime.id || sender.tab) return;
  if (message.command === "model-state") {
    reply(modelJob);
    return;
  }
  if (["download-model", "remove-model"].includes(message.command)) {
    if (modelJob || !Object.hasOwn(languages, message.language)) {
      reply(false);
      return;
    }
    modelJob = { language: message.language, command: message.command, percent: 0 };
    void changeModels(message.command, message.language);
    reply(true);
    return;
  }
  if (message.command === "microphone-permission") {
    void navigator.permissions.query({ name: "microphone" })
      .then(permission => reply(permission.state), () => reply("prompt"));
    return true;
  }
  if (message.command === "state") {
    reply(current ? { target: current.target } : null);
  } else if (message.command === "unload") {
    if (!current) dropRecognizer();
    reply(true);
  } else if (message.command === "start") {
    if (current) {
      reply(false);
      return;
    }
    current = { target: message.target, state: "loading", languageSettings: message.languageSettings };
    void start(current);
    reply(true);
  } else if (["stop", "cancel", "latch"].includes(message.command)) {
    if (!current || message.target?.key !== current.target.key) {
      reply(false);
      return;
    }
    if (message.command === "latch") current.target.continuous = true;
    if (message.command === "stop") stop(current, message.advance);
    if (message.command === "cancel") {
      const session = current;
      if (dispose(session)) notify(session, "cancelled", "ضبط لغو شد.");
    }
    reply(true);
  }
});
