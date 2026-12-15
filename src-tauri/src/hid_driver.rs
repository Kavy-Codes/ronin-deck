use hidapi::{HidApi, HidDevice};
use serde::Serialize;
use std::sync::Mutex;

const RONIN_VID: u16 = 0x320F;
const RONIN_PID_USB: u16 = 0x5055;
const CONFIG_USAGE_PAGE: u16 = 0xFF1C;
const CONFIG_USAGE: u16 = 0x0092;
const REPORT_ID: u8 = 4;
const DATA_LEN: usize = 63;

pub struct HidState {
    pub device: Mutex<Option<HidDevice>>,
}

impl HidState {
    pub fn new() -> Self {
        Self {
            device: Mutex::new(None),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HidDeviceInfo {
    pub vendor_id: u16,
    pub product_id: u16,
    pub product_name: String,
}

fn pad_report(data: &[u8]) -> [u8; 64] {
    let mut buf = [0u8; 64];
    buf[0] = REPORT_ID;
    let n = data.len().min(DATA_LEN);
    buf[1..1 + n].copy_from_slice(&data[..n]);
    buf
}

#[tauri::command]
pub fn hid_connect(state: tauri::State<'_, HidState>) -> Result<HidDeviceInfo, String> {
    let api = HidApi::new().map_err(|e| format!("HID init failed: {e}"))?;

    let target = api
        .device_list()
        .find(|d| {
            d.vendor_id() == RONIN_VID
                && d.product_id() == RONIN_PID_USB
                && d.usage_page() == CONFIG_USAGE_PAGE
                && d.usage() == CONFIG_USAGE
        })
        .or_else(|| {
            // Linux hidraw sometimes exposes interface_number 2 without parsed usage_page in older kernels
            api.device_list().find(|d| {
                d.vendor_id() == RONIN_VID
                    && d.product_id() == RONIN_PID_USB
                    && d.interface_number() == 2
            })
        })
        .ok_or_else(|| {
            "EvoFox Ronin TKL (320F:5055, FF1C/0092) not found. Switch to wired USB (Fn + 5) and check udev permissions.".to_string()
        })?;

    let product_name = target
        .product_string()
        .unwrap_or("EvoFox Ronin TKL")
        .to_string();
    let dev = target
        .open_device(&api)
        .map_err(|e| format!("Failed to open HID device (check udev rules): {e}"))?;

    let mut guard = state.device.lock().map_err(|_| "HID mutex poisoned".to_string())?;
    *guard = Some(dev);

    Ok(HidDeviceInfo {
        vendor_id: RONIN_VID,
        product_id: RONIN_PID_USB,
        product_name,
    })
}

#[tauri::command]
pub fn hid_disconnect(state: tauri::State<'_, HidState>) -> Result<(), String> {
    let mut guard = state.device.lock().map_err(|_| "HID mutex poisoned".to_string())?;
    *guard = None;
    Ok(())
}

#[tauri::command]
pub fn hid_is_connected(state: tauri::State<'_, HidState>) -> bool {
    state
        .device
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false)
}

pub fn is_usb_available() -> bool {
    let Ok(api) = HidApi::new() else { return false };
    let found = api.device_list().any(|d| {
        d.vendor_id() == RONIN_VID
            && d.product_id() == RONIN_PID_USB
            && ((d.usage_page() == CONFIG_USAGE_PAGE && d.usage() == CONFIG_USAGE)
                || d.interface_number() == 2)
    });
    found
}

#[tauri::command]
pub fn hid_list_devices() -> Vec<HidDeviceInfo> {
    let Ok(api) = HidApi::new() else { return vec![] };
    api.device_list()
        .filter(|d| {
            d.vendor_id() == RONIN_VID
                && d.product_id() == RONIN_PID_USB
                && ((d.usage_page() == CONFIG_USAGE_PAGE && d.usage() == CONFIG_USAGE)
                    || d.interface_number() == 2)
        })
        .map(|d| HidDeviceInfo {
            vendor_id: d.vendor_id(),
            product_id: d.product_id(),
            product_name: d.product_string().unwrap_or("EvoFox Ronin TKL").to_string(),
        })
        .collect()
}

#[tauri::command]
pub fn hid_send_report(state: tauri::State<'_, HidState>, data: Vec<u8>) -> Result<(), String> {
    let guard = state.device.lock().map_err(|_| "HID mutex poisoned".to_string())?;
    let dev = guard.as_ref().ok_or("Device not connected")?;
    let buf = pad_report(&data);
    dev.write(&buf).map_err(|e| format!("HID write failed: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn hid_send_pipelined(
    state: tauri::State<'_, HidState>,
    frames: Vec<Vec<u8>>,
) -> Result<(), String> {
    let guard = state.device.lock().map_err(|_| "HID mutex poisoned".to_string())?;
    let dev = guard.as_ref().ok_or("Device not connected")?;
    for frame in frames {
        let buf = pad_report(&frame);
        dev.write(&buf).map_err(|e| format!("HID stream write failed: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn hid_request(
    state: tauri::State<'_, HidState>,
    data: Vec<u8>,
    timeout_ms: Option<i32>,
) -> Result<Vec<u8>, String> {
    let guard = state.device.lock().map_err(|_| "HID mutex poisoned".to_string())?;
    let dev = guard.as_ref().ok_or("Device not connected")?;

    // Drain any stale queued input reports before sending request
    let mut drain = [0u8; 64];
    while dev.read_timeout(&mut drain, 0).unwrap_or(0) > 0 {}

    let out = pad_report(&data);
    dev.write(&out).map_err(|e| format!("HID write failed: {e}"))?;

    let cmd = data.get(2).copied().unwrap_or(0);
    let timeout = timeout_ms.unwrap_or(350);
    let mut inp = [0u8; 64];

    for _ in 0..8 {
        let n = dev
            .read_timeout(&mut inp, timeout)
            .map_err(|e| format!("HID read failed: {e}"))?;
        if n == 0 {
            break;
        }
        let slice = if inp[0] == REPORT_ID { &inp[1..n] } else { &inp[..n] };
        if slice.len() >= 7 && slice[2] == cmd {
            return Ok(slice.to_vec());
        }
    }

    Err(format!(
        "No response from keyboard (cmd 0x{cmd:02x}). Check USB mode (Fn + 5)."
    ))
}
