/**
 * pi-alerts Extension
 * 
 * Play customizable chimes and notifications when tasks are complete.
 * Supports:
 * - Custom notes/songs via text-to-tone
 * - Native macOS notifications
 * - Text-to-speech announcements
 */

import { homedir, platform } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";

import { Type } from "@sinclair/typebox";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

const SETTINGS_FILE = join(homedir(), ".pi", "pi-alerts-settings.json");

interface AlertSettings {
  // Sound mode: "tone" | "beep" | "speech" | "notification" | "silent"
  defaultMode: "tone" | "beep" | "speech" | "notification" | "silent";
  
  // For tone mode: frequencies (Hz) and durations (ms) for each note
  // Default is a pleasant chime sequence
  toneSequence: Array<{ frequency: number; duration: number }>;
  
  // For beep mode: number of system beeps
  beepCount: number;
  
  // For beep mode: delay between beeps in ms
  beepDelayMs: number;
  
  // For beep mode on macOS: which system sound to use
  beepSound: string;
  
  // For speech mode: what to say when done
  speechText: string;
  
  // For notification mode: notification title
  notificationTitle: string;
  
  // Master volume (0-100)
  volume: number;
}

const DEFAULT_SETTINGS: AlertSettings = {
  defaultMode: "beep",
  toneSequence: [
    { frequency: 523.25, duration: 150 },  // C5
    { frequency: 659.25, duration: 150 },  // E5
    { frequency: 783.99, duration: 300 },  // G5
  ],
  beepCount: 1,
  beepDelayMs: 200,
  beepSound: "Glass",  // macOS system sound name (without .aiff)
  speechText: "Task complete!",
  notificationTitle: "pi Alert",
  volume: 80,
};

// Platform check
const IS_MAC = platform() === "darwin";
const IS_LINUX = platform() === "linux";
const IS_WINDOWS = platform() === "win32";

function loadSettings(): AlertSettings {
  try {
    if (existsSync(SETTINGS_FILE)) {
      const data = readFileSync(SETTINGS_FILE, "utf-8");
      const loaded = JSON.parse(data);
      // Merge with defaults to handle new settings
      return { ...DEFAULT_SETTINGS, ...loaded };
    }
  } catch {
    // Ignore errors, return defaults
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: AlertSettings): void {
  try {
    const dir = join(homedir(), ".pi");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch {
    // Ignore errors
  }
}

// Parse note notation like "C4", "E5", "A#3" to frequency
// Uses A4 = 440 Hz as reference
function noteToFrequency(note: string): number {
  // Semitone offsets from A (A=0)
  const noteOffsets: Record<string, number> = {
    'C': -9,  // C is 9 semitones below A
    'D': -7,
    'E': -5,
    'F': -4,
    'G': -2,
    'A': 0,
    'B': 2,
  };
  
  // Parse note with optional sharp/flat
  const match = note.match(/^([A-G])([#b])?(-?\d+)$/);
  if (!match) return 440; // Default to A4
  
  const [, noteName, accidental, octaveStr] = match;
  const octave = parseInt(octaveStr);
  
  // Get semitone offset from A4
  let semitones = noteOffsets[noteName];
  
  // Apply accidentals
  if (accidental === '#') semitones += 1;
  if (accidental === 'b') semitones -= 1;
  
  // Calculate frequency: f = 440 * 2^(semitones/12) * 2^(octave-4)
  const freq = 440 * Math.pow(2, semitones / 12) * Math.pow(2, octave - 4);
  
  return Math.round(freq * 100) / 100;
}

// Parse a song string like "C4:200,E4:200,G4:400" to tone sequence
function parseSongToSequence(song: string): Array<{ frequency: number; duration: number }> {
  const notes = song.split(',').map(n => n.trim()).filter(n => n);
  return notes.map(note => {
    const [notePart, durationStr] = note.split(':');
    const frequency = noteToFrequency(notePart.trim());
    const duration = durationStr ? parseInt(durationStr) : 200;
    return { frequency, duration };
  }).filter(n => !isNaN(n.frequency));
}

// Generate a simple WAV file for a single note
function generateWavNote(frequency: number, durationMs: number, volume: number): Buffer {
  const sampleRate = 44100;
  const numSamples = Math.floor(sampleRate * durationMs / 1000);
  const volumeNorm = volume / 100;
  
  // WAV header (44 bytes) + samples
  const buffer = Buffer.alloc(44 + numSamples * 2);
  
  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + numSamples * 2, 4);  // File size - 8
  buffer.write('WAVE', 8);
  
  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);  // Chunk size
  buffer.writeUInt16LE(1, 20);   // Audio format (PCM)
  buffer.writeUInt16LE(1, 22);   // Num channels
  buffer.writeUInt32LE(sampleRate, 24);  // Sample rate
  buffer.writeUInt32LE(sampleRate * 2, 28);  // Byte rate
  buffer.writeUInt16LE(2, 32);   // Block align
  buffer.writeUInt16LE(16, 34);  // Bits per sample
  
  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(numSamples * 2, 40);  // Data size
  
  // Generate sine wave samples
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    // Sine wave with fade in/out envelope
    let envelope = 1;
    const fadeLength = Math.floor(numSamples * 0.1);
    if (i < fadeLength) {
      envelope = i / fadeLength;
    } else if (i > numSamples - fadeLength) {
      envelope = (numSamples - i) / fadeLength;
    }
    const sample = Math.sin(2 * Math.PI * frequency * t) * volumeNorm * envelope;
    const intSample = Math.max(-32768, Math.min(32767, Math.floor(sample * 32767)));
    buffer.writeInt16LE(intSample, 44 + i * 2);
  }
  
  return buffer;
}

// Generate a glass-like sound with harmonics (for cross-platform beep)
function generateGlassNote(frequency: number, durationMs: number, volume: number): Buffer {
  const sampleRate = 44100;
  const numSamples = Math.floor(sampleRate * durationMs / 1000);
  const volumeNorm = volume / 100;
  const buffer = Buffer.alloc(44 + numSamples * 2);
  
  // WAV header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + numSamples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(numSamples * 2, 40);
  
  // Glass-like: fundamental + harmonics, short envelope
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const progress = i / numSamples;
    
    // Very short attack, then exponential decay
    let envelope;
    const attackSamples = Math.floor(numSamples * 0.005); // 0.5% attack
    if (i < attackSamples) {
      envelope = i / attackSamples;
    } else {
      envelope = Math.exp(-8 * progress); // quick decay
    }
    
    // Add harmonics for glass-like timbre
    let sample = Math.sin(2 * Math.PI * frequency * t);
    sample += 0.5 * Math.sin(2 * Math.PI * frequency * 2.756 * t); // minor 3rd harmonic
    sample += 0.25 * Math.sin(2 * Math.PI * frequency * 5.404 * t); // more bell-like
    sample += 0.1 * Math.sin(2 * Math.PI * frequency * 8.933 * t);
    
    sample = sample * volumeNorm * envelope * 0.3;
    const intSample = Math.max(-32768, Math.min(32767, Math.floor(sample * 32767)));
    buffer.writeInt16LE(intSample, 44 + i * 2);
  }
  
  return buffer;
}

// Play a tone sequence using generated WAV files
async function playToneSequence(pi: ExtensionAPI, sequence: Array<{ frequency: number; duration: number }>, volume: number): Promise<void> {
  const tempDir = join(homedir(), ".pi", "temp");
  if (!existsSync(tempDir)) {
    mkdirSync(tempDir, { recursive: true });
  }
  
  // Generate WAV files for each note
  for (let i = 0; i < sequence.length; i++) {
    const note = sequence[i];
    const wavFile = join(tempDir, `note_${Date.now()}_${i}.wav`);
    const wavBuffer = generateWavNote(note.frequency, note.duration, volume);
    writeFileSync(wavFile, wavBuffer);
    
    // Play the file
    if (IS_MAC) {
      await pi.exec("afplay", [wavFile]);
    } else if (IS_LINUX) {
      try {
        await pi.exec("bash", ["-c", `aplay "${wavFile}" 2>/dev/null || paplay "${wavFile}" 2>/dev/null || echo -e '\\a'`]);
      } catch {
        await pi.exec("bash", ["-c", "echo -e '\\a'"]);
      }
    } else {
      // Windows fallback
      await pi.exec("powershell", ["-c", `(New-Object System.Media.SoundPlayer("${wavFile.replace(/\\/g, '\\\\')}")).PlaySync()`]);
    }
    
    // Cleanup temp file
    try { require('node:fs').unlinkSync(wavFile); } catch { /* ignore */ }
  }
}

async function playNativeNotification(pi: ExtensionAPI, title: string, volume: number): Promise<void> {
  if (IS_MAC) {
    try {
      // Use AppleScript for macOS notification
      await pi.exec("bash", ["-c", `osascript -e 'display notification "Task complete!" with title "${title}"'`]);
    } catch {
      // Fallback: beep
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
  
  if (IS_LINUX) {
    try {
      // Try notify-send for Linux
      await pi.exec("bash", ["-c", `notify-send "${title}" "Task complete!" || echo -e '\\a'`]);
    } catch {
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
  
  if (IS_WINDOWS) {
    try {
      // PowerShell notification for Windows
      await pi.exec("powershell", ["-c", `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); $xml.GetElementsByTagName('text')[0].AppendChild($xml.CreateTextNode('$title')) | Out-Null; $xml.GetElementsByTagName('text')[1].AppendChild($xml.CreateTextNode('Task complete!')) | Out-Null; [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('pi').Show([Windows.UI.Notifications.ToastNotification]::new($xml))`]);
    } catch {
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
}

async function playSpeech(pi: ExtensionAPI, text: string, volume: number): Promise<void> {
  if (IS_MAC) {
    try {
      await pi.exec("say", ["-v", "Samantha", `-r ${Math.round(150 + volume/2)}`, `"${text}"`]);
    } catch {
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
  
  if (IS_LINUX) {
    try {
      await pi.exec("bash", ["-c", `espeak "${text}" || espeak-ng "${text}" || echo -e '\\a'`]);
    } catch {
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
  
  if (IS_WINDOWS) {
    try {
      await pi.exec("powershell", ["-c", `Add-Type -AssemblyName System.Speech; $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; $synth.Rate = ${Math.round((volume - 50) / 10)}; $synth.Speak('${text}')`]);
    } catch {
      await pi.exec("bash", ["-c", "echo -e '\\a'"]);
    }
    return;
  }
}

// Play a beep (or multiple beeps with delay) - cross-platform
async function playBeep(pi: ExtensionAPI, count: number, delayMs: number, volume: number, soundName: string): Promise<void> {
  const tempDir = join(homedir(), ".pi", "temp");
  if (!existsSync(tempDir)) {
    mkdirSync(tempDir, { recursive: true });
  }
  
  // Determine sound file to use
  let beepFile: string;
  let cleanup = false;
  
  if (IS_MAC) {
    // On macOS, use the configured system sound
    beepFile = `/System/Library/Sounds/${soundName}.aiff`;
    // Fallback to Glass if sound doesn't exist
    if (!existsSync(beepFile)) {
      beepFile = "/System/Library/Sounds/Glass.aiff";
    }
  } else {
    // On other platforms, generate a glass-like tone with harmonics
    beepFile = join(tempDir, `beep_${Date.now()}.wav`);
    const wavBuffer = generateGlassNote(1318.6, 100, volume);
    writeFileSync(beepFile, wavBuffer);
    cleanup = true;
  }
  
  for (let i = 0; i < count; i++) {
    if (IS_MAC) {
      await pi.exec("afplay", [beepFile]);
    } else if (IS_LINUX) {
      try {
        await pi.exec("bash", ["-c", `aplay "${beepFile}" 2>/dev/null || paplay "${beepFile}" 2>/dev/null || play "${beepFile}" 2>/dev/null || echo -e '\\a'`]);
      } catch {
        await pi.exec("bash", ["-c", "echo -e '\\a'"]);
      }
    } else {
      // Windows
      await pi.exec("powershell", ["-c", `(New-Object System.Media.SoundPlayer("${beepFile.replace(/\\/g, '\\\\')}")).PlaySync()`]);
    }
    if (i < count - 1) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  
  // Cleanup generated file only
  if (cleanup) {
    try { unlinkSync(beepFile); } catch { /* ignore */ }
  }
}

async function playAlert(pi: ExtensionAPI, mode: "tone" | "beep" | "speech" | "notification" | "silent", settings: AlertSettings): Promise<void> {
  if (mode === "silent") return;
  
  switch (mode) {
    case "beep":
      await playBeep(pi, settings.beepCount, settings.beepDelayMs, settings.volume, settings.beepSound);
      break;
    case "tone":
      await playToneSequence(pi, settings.toneSequence, settings.volume);
      break;
    case "notification":
      await playNativeNotification(pi, settings.notificationTitle, settings.volume);
      break;
    case "speech":
      await playSpeech(pi, settings.speechText, settings.volume);
      break;
  }
}

export default function (pi: ExtensionAPI) {
  // Load settings on startup
  let settings = loadSettings();
  
  // Register the main alert tool
  pi.registerTool({
    name: "task_done_chime",
    label: "Task Done Chime",
    description: "Play a chime, notification, or speech when a task is complete. Use this tool when you finish a task and want to alert the user.",
    parameters: Type.Object({
      mode: Type.Optional(Type.Union([
        Type.Literal("tone"),
        Type.Literal("beep"),
        Type.Literal("speech"),
        Type.Literal("notification"),
        Type.Literal("silent")
      ], { description: "Alert mode: 'beep' (system bell), 'tone' (chime), 'speech' (text-to-speech), 'notification' (system notification), or 'silent' (no sound)" })),
      customSong: Type.Optional(Type.String({ description: "Custom song in format 'C4:200,E4:200,G4:400' (note:duration in ms). Only applies to 'tone' mode." })),
      customText: Type.Optional(Type.String({ description: "Custom text to speak. Only applies to 'speech' mode." })),
      title: Type.Optional(Type.String({ description: "Custom notification title. Only applies to 'notification' mode." })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      // Check if cancelled
      if (signal?.aborted) {
        return { content: [{ type: "text", text: "Alert cancelled" }] };
      }
      
      // Determine mode
      const mode = (params.mode || settings.defaultMode) as "tone" | "beep" | "speech" | "notification" | "silent";
      
      // Create temporary settings override if needed
      let tempSettings = { ...settings };
      if (params.customSong && mode === "tone") {
        tempSettings.toneSequence = parseSongToSequence(params.customSong);
      }
      if (params.customText && mode === "speech") {
        tempSettings.speechText = params.customText;
      }
      if (params.title && mode === "notification") {
        tempSettings.notificationTitle = params.title;
      }
      
      await playAlert(pi, mode, tempSettings);
      
      return {
        content: [{ type: "text", text: `Alert played: ${mode}` }],
        details: { mode, settings: tempSettings }
      };
    },
  });
  
  // Register command to show/change settings
  pi.registerCommand("alert", {
    description: "Configure pi-alerts settings. Usage: /alert [mode|song|text|title|volume|status|test]",
    getArgumentCompletions: (prefix: string) => {
      const options = ["mode", "song", "text", "title", "volume", "status", "test", "list-sounds"];
      const filtered = options.filter(o => o.startsWith(prefix));
      return filtered.map(v => ({ value: v, label: v }));
    },
    handler: async (args, ctx) => {
      const parts = args.split(/\s+/);
      const subcmd = parts[0]?.toLowerCase();
      const value = parts.slice(1).join(' ');
      
      switch (subcmd) {
        case "mode": {
          if (!value) {
            ctx.ui.notify(`Current mode: ${settings.defaultMode}`, "info");
            return;
          }
          if (!["tone", "speech", "notification", "silent"].includes(value)) {
            ctx.ui.notify("Invalid mode. Use: tone, speech, notification, or silent", "error");
            return;
          }
          settings.defaultMode = value as any;
          saveSettings(settings);
          ctx.ui.notify(`Alert mode set to: ${value}`, "success");
          break;
        }
        
        case "song": {
          if (!value) {
            ctx.ui.notify("Current tone sequence: " + settings.toneSequence.map(n => `${n.frequency}Hz:${n.duration}ms`).join(", "), "info");
            return;
          }
          if (value === "default") {
            settings.toneSequence = [...DEFAULT_SETTINGS.toneSequence];
            saveSettings(settings);
            ctx.ui.notify("Tone sequence reset to default", "success");
          } else {
            const sequence = parseSongToSequence(value);
            if (sequence.length === 0) {
              ctx.ui.notify("Invalid song format. Use: C4:200,E4:200,G4:400", "error");
              return;
            }
            settings.toneSequence = sequence;
            saveSettings(settings);
            ctx.ui.notify(`Song set to: ${value}`, "success");
          }
          break;
        }
        
        case "text": {
          if (!value) {
            ctx.ui.notify(`Current speech text: "${settings.speechText}"`, "info");
            return;
          }
          settings.speechText = value;
          saveSettings(settings);
          ctx.ui.notify(`Speech text set to: "${value}"`, "success");
          break;
        }
        
        case "title": {
          if (!value) {
            ctx.ui.notify(`Current notification title: "${settings.notificationTitle}"`, "info");
            return;
          }
          settings.notificationTitle = value;
          saveSettings(settings);
          ctx.ui.notify(`Notification title set to: "${value}"`, "success");
          break;
        }
        
        case "beeps": {
          if (!value) {
            ctx.ui.notify(`Current beep count: ${settings.beepCount}`, "info");
            return;
          }
          const count = parseInt(value);
          if (isNaN(count) || count < 1 || count > 10) {
            ctx.ui.notify("Beep count must be 1-10", "error");
            return;
          }
          settings.beepCount = count;
          saveSettings(settings);
          ctx.ui.notify(`Beep count set to: ${count}`, "success");
          break;
        }
        
        case "delay": {
          if (!value) {
            ctx.ui.notify(`Current beep delay: ${settings.beepDelayMs}ms`, "info");
            return;
          }
          const delay = parseInt(value);
          if (isNaN(delay) || delay < 50 || delay > 2000) {
            ctx.ui.notify("Delay must be 50-2000ms", "error");
            return;
          }
          settings.beepDelayMs = delay;
          saveSettings(settings);
          ctx.ui.notify(`Beep delay set to: ${delay}ms`, "success");
          break;
        }
        
        case "sound": {
          if (!value) {
            ctx.ui.notify(`Current beep sound: ${settings.beepSound}`, "info");
            return;
          }
          if (value === "list") {
            // Show available sounds
            const sounds = [
              "Glass", "Tink", "Pop", "Basso", "Blow", "Bottle",
              "Frog", "Glass", "Morse", "Ping", "Pop", "Submarine", "Symbol"
            ];
            ctx.ui.notify(`Available sounds: ${sounds.join(", ")}`, "info");
            return;
          }
          // Verify sound exists on macOS
          if (IS_MAC && !existsSync(`/System/Library/Sounds/${value}.aiff`)) {
            ctx.ui.notify(`Sound '${value}' not found. Use /alert sound list to see available sounds.`, "error");
            return;
          }
          settings.beepSound = value;
          saveSettings(settings);
          ctx.ui.notify(`Beep sound set to: ${value}`, "success");
          // Play a preview
          await playBeep(pi, 1, 0, settings.volume, settings.beepSound);
          break;
        }
        
        case "volume": {
          if (!value) {
            ctx.ui.notify(`Current volume: ${settings.volume}%`, "info");
            return;
          }
          const vol = parseInt(value);
          if (isNaN(vol) || vol < 0 || vol > 100) {
            ctx.ui.notify("Volume must be 0-100", "error");
            return;
          }
          settings.volume = vol;
          saveSettings(settings);
          ctx.ui.notify(`Volume set to: ${vol}%`, "success");
          break;
        }
        
        case "status": {
          const lines = [
            `Mode: ${settings.defaultMode}`,
            `Volume: ${settings.volume}%`,
            `Beeps: ${settings.beepCount} (${settings.beepDelayMs}ms delay)`,
            `Sound: ${settings.beepSound}`,
            `Tone: ${settings.toneSequence.length} notes`,
            `Speech: "${settings.speechText}"`,
            `Title: "${settings.notificationTitle}"`,
            `Platform: ${platform()}`
          ];
          ctx.ui.setWidget("pi-alerts", lines, { placement: "belowEditor" });
          setTimeout(() => ctx.ui.setWidget("pi-alerts", undefined), 10000);
          return;
        }
        
        case "test": {
          const mode = parts[1] as any || settings.defaultMode;
          await playAlert(pi, mode, settings);
          ctx.ui.notify(`Test alert played: ${mode}`, "info");
          return;
        }
        
        case "list-sounds": {
          if (!IS_MAC) {
            ctx.ui.notify("Sound listing only available on macOS", "info");
            return;
          }
          ctx.ui.notify("Available system sounds on macOS:", "info");
          // List common macOS sounds
          const sounds = [
            "/System/Library/Sounds/Tink.aiff",
            "/System/Library/Sounds/Pop.aiff",
            "/System/Library/Sounds/Basso.aiff",
            "/System/Library/Sounds/Blow.aiff",
            "/System/Library/Sounds/Bottle.aiff",
            "/System/Library/Sounds/Frog.aiff",
            "/System/Library/Sounds/Glass.aiff",
            "/System/Library/Sounds/Morse.aiff",
            "/System/Library/Sounds/Submarine.aiff",
            "/System/Library/Sounds/Ding.aiff"
          ];
          const available = sounds.filter(s => existsSync(s));
          ctx.ui.setWidget("pi-alerts-sounds", available.map(s => `• ${s.split('/').pop()}`), { placement: "belowEditor" });
          setTimeout(() => ctx.ui.setWidget("pi-alerts-sounds", undefined), 15000);
          return;
        }
        
        case "": {
          // Show current settings
          ctx.ui.notify(
            `pi-alerts: mode=${settings.defaultMode}, volume=${settings.volume}%\n` +
            `Beeps: ${settings.beepCount}x ${settings.beepSound} (${settings.beepDelayMs}ms delay)\n` +
            `Speech: "${settings.speechText}"`,
            "info"
          );
          return;
        }
        
        default:
          ctx.ui.notify(
            "Usage: /alert [mode|sound|beeps|delay|volume|status|test]\n" +
            "  /alert mode [tone|beep|speech|notification|silent]\n" +
            "  /alert sound [Glass|Tink|Pop|Basso|...]  # choose sound (macOS)\n" +
            "  /alert sound list                        # show available sounds\n" +
            "  /alert beeps [1-10]                     # number of beeps\n" +
            "  /alert delay [50-2000]                  # ms between beeps\n" +
            "  /alert volume [0-100]\n" +
            "  /alert status\n" +
            "  /alert test [mode]\n" +
            "  /alert volume [0-100]\n" +
            "  /alert status\n" +
            "  /alert test [mode]",
            "info"
          );
      }
    },
  });
  
  // Register shortcut to test alert (ctrl+shift+.)
  pi.registerShortcut("ctrl+shift+.", {
    description: "Test the current alert",
    handler: async (ctx) => {
      await playAlert(pi, settings.defaultMode, settings);
      ctx.ui.notify(`Alert test: ${settings.defaultMode}`, "info");
    },
  });
  
  // Notify on session start
  pi.on("session_start", async (_event, ctx) => {
    // Don't notify on every session to avoid spam
    // Just register the commands silently
    ctx.ui?.setStatus("pi-alerts", `${settings.defaultMode}`);
  });
}
