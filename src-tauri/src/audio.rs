use std::{
    f32::consts::PI,
    io::Read,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};
use tauri::{AppHandle, Emitter};

const SAMPLE_RATE: f32 = 44100.0;
const FRAME_SAMPLES: usize = 1024;
const NUM_BANDS: usize = 24;

pub struct AudioState {
    running: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
}

impl AudioState {
    pub fn new() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            child: Arc::new(Mutex::new(None)),
        }
    }

    pub fn stop_internal(&self) {
        self.running.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

impl Drop for AudioState {
    fn drop(&mut self) {
        self.stop_internal();
    }
}

fn default_monitor_source() -> Option<String> {
    let out = Command::new("pactl").arg("get-default-sink").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let sink = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if sink.is_empty() {
        None
    } else {
        Some(format!("{sink}.monitor"))
    }
}

struct AudioDsp {
    band_floor: [f32; NUM_BANDS],
    band_smooth: [f32; NUM_BANDS],
    agc_peak: f32,
}

impl AudioDsp {
    fn new() -> Self {
        Self {
            band_floor: [0.0; NUM_BANDS],
            band_smooth: [0.0; NUM_BANDS],
            agc_peak: 0.12,
        }
    }

    fn compute_24_bands(&mut self, samples: &[f32]) -> Vec<f32> {
        let mut raw = [0.0f32; NUM_BANDS];
        let n = samples.len() as f32;
        let f_min: f32 = 55.0;
        let f_max: f32 = 14000.0;
        let ratio = (f_max / f_min).powf(1.0 / (NUM_BANDS as f32 - 1.0));
        let mut frame_peak: f32 = 0.0;

        for i in 0..NUM_BANDS {
            let freq = f_min * ratio.powi(i as i32);
            let omega = 2.0 * PI * freq / SAMPLE_RATE;
            let coeff = 2.0 * omega.cos();
            let mut s1 = 0.0f32;
            let mut s2 = 0.0f32;
            for &x in samples {
                let s0 = x + coeff * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
            // Compensate natural 1/f music roll-off so mids & highs match bass energy
            let mag = (power.sqrt() / (n * 0.22)) * (1.0 + i as f32 * 0.11);
            // Track slow baseline per band so constant 808 rumble doesn't pin bars at 100%
            self.band_floor[i] = self.band_floor[i] * 0.985 + mag * 0.015;
            let dynamic = (mag - self.band_floor[i] * 0.45).max(0.0);
            raw[i] = dynamic;
            if dynamic > frame_peak {
                frame_peak = dynamic;
            }
        }

        // Adaptive Auto-Gain Control (fast rise on drops, slow decay in quiet breaks)
        self.agc_peak = (self.agc_peak * 0.992).max(frame_peak).max(0.06);

        let mut bands = Vec::with_capacity(NUM_BANDS);
        for i in 0..NUM_BANDS {
            let norm = (raw[i] / self.agc_peak).clamp(0.0, 1.0);
            // Gentle perceptual curve with dynamic headroom
            let shaped = ((1.0 + norm * 6.0).ln() / 7.0f32.ln()).powf(1.25).clamp(0.0, 1.0);
            let prev = self.band_smooth[i];
            let coeff = if shaped > prev { 0.65 } else { 0.20 };
            let sm = prev + (shaped - prev) * coeff;
            self.band_smooth[i] = sm;
            bands.push((sm * 1000.0).round() / 1000.0);
        }
        bands
    }
}

#[tauri::command]
pub fn audio_status(state: tauri::State<'_, AudioState>) -> bool {
    state.running.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn audio_stop(state: tauri::State<'_, AudioState>) -> bool {
    state.stop_internal();
    false
}

#[tauri::command]
pub fn audio_start(app: AppHandle, state: tauri::State<'_, AudioState>) -> Result<bool, String> {
    if state.running.load(Ordering::SeqCst) {
        return Ok(true);
    }

    let mut cmd = Command::new("parec");
    cmd.args(["--format=s16le", "--rate=44100", "--channels=1", "--latency-msec=25"]);
    if let Some(mon) = default_monitor_source() {
        cmd.arg(format!("--device={mon}"));
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start parec (install pulseaudio-utils / pipewire-pulse): {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture parec stdout".to_string())?;

    {
        let mut guard = state.child.lock().map_err(|_| "Audio mutex poisoned".to_string())?;
        *guard = Some(child);
    }
    state.running.store(true, Ordering::SeqCst);

    let running = Arc::clone(&state.running);
    let child_arc = Arc::clone(&state.child);

    thread::spawn(move || {
        let mut reader = stdout;
        let mut raw = vec![0u8; FRAME_SAMPLES * 2];
        let mut samples = vec![0.0f32; FRAME_SAMPLES];
        let hann: Vec<f32> = (0..FRAME_SAMPLES)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FRAME_SAMPLES as f32 - 1.0)).cos()))
            .collect();
        let mut dsp = AudioDsp::new();

        while running.load(Ordering::Relaxed) {
            if reader.read_exact(&mut raw).is_err() {
                break;
            }
            for i in 0..FRAME_SAMPLES {
                let v = i16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]) as f32 / 32768.0;
                samples[i] = v * hann[i];
            }
            let levels = dsp.compute_24_bands(&samples);
            let _ = app.emit("ronin://audio-levels", levels);
        }

        running.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = child_arc.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    });

    Ok(true)
}
