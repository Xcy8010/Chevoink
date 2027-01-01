package com.chevoink.app;

import android.content.Context;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.telephony.PhoneStateListener;
import android.telephony.SignalStrength;
import android.telephony.TelephonyManager;

/** Only anonymous level buckets are exposed. No carrier, cell identity, SSID or location. */
final class FoldSignals {
    private TelephonyManager telephony;
    private PhoneStateListener observer;
    private Integer cellular;
    private Integer wifi;

    Integer cellular() { return cellular; }
    Integer wifi() { return wifi; }

    static Integer cellularBars(int value) {
        return value >= 0 && value <= 4 ? value : null;
    }

    // PhoneStateListener is available across our entire API range (24+).
    // Listen only for SignalStrength, never cell information or phone state.
    @SuppressWarnings("deprecation")
    void start(Context context, Runnable changed) {
        try {
            telephony = context.getSystemService(TelephonyManager.class);
            if (telephony == null) return;
            observer = new PhoneStateListener() {
                @Override public void onSignalStrengthsChanged(SignalStrength value) {
                    if (this != observer) return;
                    cellular = value == null ? null : cellularBars(value.getLevel());
                    changed.run();
                }
            };
            telephony.listen(observer, PhoneStateListener.LISTEN_SIGNAL_STRENGTHS);
        } catch (RuntimeException unavailable) {
            // Wi-Fi only tablets and restricted profiles need no extra permission.
            stop();
        }
    }

    @SuppressWarnings("deprecation")
    void updateWifi(NetworkCapabilities capabilities) {
        wifi = null;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || capabilities == null
                || !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return;
        int rssi = capabilities.getSignalStrength();
        if (rssi > -127 && rssi < 0) wifi = WifiManager.calculateSignalLevel(rssi, 4);
    }

    @SuppressWarnings("deprecation")
    void stop() {
        PhoneStateListener old = observer;
        observer = null;
        if (telephony != null && old != null) {
            try { telephony.listen(old, PhoneStateListener.LISTEN_NONE); }
            catch (RuntimeException ignored) { /* The radio service may already be gone. */ }
        }
        telephony = null;
        cellular = null;
        wifi = null;
    }
}
