package com.chevoink.app;

import android.content.res.Configuration;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.util.TypedValue;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import org.json.JSONObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Window-level immersive reading; all measurements are CSS pixels.
 * enter keeps the legacy stable physical safe area (measurement=stable).
 * getInsets, exit and insetsChanged report only WebView-uncovered space (measurement=remaining).
 */
@CapacitorPlugin(name = "ImmersiveMode")
public class ImmersiveModePlugin extends Plugin {
    private WindowState normalState;
    private WindowState fittedState;
    private View observedDecor;
    private String lastInsets;
    private Window appearanceWindow;
    private BarAppearance desiredAppearance;
    private boolean tabletStatusRequested;
    private boolean foldStatusRequested;
    private boolean foldStatusActive;
    private String cachedFoldLayout;
    private int foldDecorWidth, foldDecorHeight;
    private final FoldSignals foldSignals = new FoldSignals();
    private boolean tabletStatusActive;
    private boolean tabletStatusOwned;
    private boolean centerImeRequested;
    private boolean centerImeOverlay;
    private boolean presentationPaused;
    private Integer tabletBatteryLevel;
    private Boolean tabletCharging;
    private String tabletTransport = "unknown";
    private String lastTabletStatus;
    private ConnectivityManager tabletConnectivity;
    private ConnectivityManager.NetworkCallback tabletNetworkCallback;
    private boolean tabletBatteryRegistered;
    private final BroadcastReceiver tabletBatteryReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            readTabletBattery(intent);
            publishTabletStatus(null);
        }
    };
    private final ViewTreeObserver.OnGlobalLayoutListener layoutListener = this::publishInsets;
    private final ViewTreeObserver.OnWindowFocusChangeListener focusListener = focused -> {
        if (!focused || !foldStatusRequested || presentationPaused || observedDecor == null) return;
        cachedFoldLayout = null;
        refreshTabletPresentation(getActivity().getWindow(), true);
        publishInsets();
    };

    /** Appearance only: never changes bar visibility, decor fitting, cutouts or IME policy. */
    @PluginMethod
    public void setSystemBarAppearance(PluginCall call) {
        String color = call.getString("color");
        Boolean dark = call.getBoolean("dark");
        String navigationColor = call.getString("navigationColor", color);
        Boolean navigationDark = call.getBoolean("navigationDark", dark);
        if (!SystemBarAppearancePolicy.validColor(color) || dark == null
                || !SystemBarAppearancePolicy.validColor(navigationColor) || navigationDark == null) {
            call.reject("Expected system bar colors #RRGGBB and boolean icon styles", "INVALID_APPEARANCE");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) { call.reject("Activity unavailable", "UNAVAILABLE"); return; }
        Window window = activity.getWindow();
        activity.runOnUiThread(() -> {
            if (!isCurrentWindow(activity, window)) { call.reject("Activity changed", "UNAVAILABLE"); return; }
            if (!canSetOpaqueBars(window)) {
                call.reject("This window requires edge-to-edge surface drawing", "UNSUPPORTED_LAYOUT");
                return;
            }
            try {
                BarAppearance next = new BarAppearance(Color.parseColor(color), dark,
                        Color.parseColor(navigationColor), navigationDark, Boolean.TRUE.equals(call.getBoolean("studio")));
                next.apply(window, webViewParent(), fittedState != null);
                appearanceWindow = window;
                desiredAppearance = next;
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("System bar appearance failed", "APPEARANCE_FAILED", error);
            }
        });
    }

    private boolean isCurrentWindow(Activity activity, Window window) {
        return getActivity() == activity && !activity.isFinishing() && !activity.isDestroyed()
                && activity.getWindow() == window;
    }

    private boolean canSetOpaqueBars(Window window) {
        TypedValue optOut = new TypedValue();
        boolean optedOut = Build.VERSION.SDK_INT >= 35
                && window.getContext().getTheme().resolveAttribute(android.R.attr.windowOptOutEdgeToEdgeEnforcement, optOut, true)
                && optOut.data != 0;
        return SystemBarAppearancePolicy.canColor(Build.VERSION.SDK_INT,
                window.getContext().getApplicationInfo().targetSdkVersion, optedOut);
    }

    private void reapplyAppearance(Window window) {
        if (appearanceWindow == window && desiredAppearance != null && canSetOpaqueBars(window)) {
            desiredAppearance.apply(window, webViewParent(), fittedState != null);
        } else if (fittedState != null) {
            int splashColor = getActivity().getColor(R.color.splashBackground);
            new BarAppearance(splashColor, false, splashColor, false, false).apply(window, webViewParent(), true);
        }
    }

    /** The current Web document owns normal edge-to-edge presentation. */
    @PluginMethod
    public void enableEdgeToEdge(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            try {
                enableDocumentEdgeToEdge(window);
                // Return the overlay bands immediately, before the fitted WebView rectangle expands.
                call.resolve(readInsets(false, true));
            } catch (RuntimeException error) {
                call.reject("Edge-to-edge could not be enabled", "EDGE_TO_EDGE_FAILED", error);
            }
        });
    }

    private void enableDocumentEdgeToEdge(Window window) {
        if (fittedState != null) return;
        WindowState previous = new WindowState(window, webViewParent(), normalState == null);
        fittedState = normalState == null ? previous : normalState;
        try {
            applyEdgeToEdge(window);
        } catch (RuntimeException error) {
            fittedState = null;
            try {
                edgeLayout().setPresentation(false, false);
                previous.restore(window);
                if (normalState != null) applyImmersive(window);
            } catch (RuntimeException restoreError) {
                error.addSuppressed(restoreError);
            }
            throw error;
        }
    }

    void resetDocumentPresentation() {
        tabletStatusRequested = false;
        foldStatusRequested = false;
        centerImeRequested = false;
        refreshTabletPresentation(getActivity().getWindow());
        if (fittedState == null && normalState == null) return;
        Window window = getActivity().getWindow();
        WindowState restore = fittedState != null ? fittedState : normalState;
        try {
            edgeLayout().setPresentation(false, false);
            restore.restore(window);
            fittedState = null;
            normalState = null;
            lastInsets = null;
            reapplyAppearance(window);
        } catch (RuntimeException error) {
            Log.e("ImmersiveMode", "Failed to reset document presentation", error);
        }
    }

    void detachRenderer() {
        resetDocumentPresentation();
        desiredAppearance = null;
        appearanceWindow = null;
        fittedState = null;
        normalState = null;
    }

    private EdgeToEdgeLayout edgeLayout() {
        return getActivity().findViewById(R.id.edgeToEdgeLayout);
    }

    private void applyEdgeToEdge(Window window) {
        layoutAtWindowEdges(window);
        edgeLayout().setPresentation(true, normalState != null);
        refreshTabletPresentation(window);
        reapplyAppearance(window);
    }

    private View webViewParent() {
        View webView = getBridge().getWebView();
        if (webView == null || !(webView.getParent() instanceof View)) {
            throw new IllegalStateException("WebView canvas unavailable");
        }
        return (View) webView.getParent();
    }

    private void scheduleAppearanceRefresh() {
        Activity activity = getActivity();
        Window window = activity.getWindow();
        // Capacitor's core configuration handlers can update icon appearance too.
        window.getDecorView().post(() -> {
            if (isCurrentWindow(activity, window)) {
                try { reapplyAppearance(window); }
                catch (RuntimeException error) { Log.e("ImmersiveMode", "Appearance refresh failed; rollback attempted", error); }
            }
        });
    }

    @Override
    public void load() {
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            observedDecor = window.getDecorView();
            // Capacitor SystemBars and Keyboard keep their own apply-insets listeners.
            observedDecor.getViewTreeObserver().addOnGlobalLayoutListener(layoutListener);
            observedDecor.getViewTreeObserver().addOnWindowFocusChangeListener(focusListener);
            edgeLayout().setInsetsObserver(this::onLayoutInsets);
            ViewCompat.requestApplyInsets(observedDecor);
        });
    }

    @PluginMethod
    public void enter(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                Window window = getActivity().getWindow();
                // Repeated enter must not overwrite the normal state with the hidden state.
                if (normalState == null) normalState = new WindowState(window, webViewParent(), fittedState == null);
                refreshTabletPresentation(window);
                applyImmersive(window);
                // Preserve old Web clients that only consume enter's top/bottom once.
                call.resolve(readInsets(true));
            } catch (Exception e) {
                if (normalState != null) {
                    try {
                        normalState.restore(getActivity().getWindow());
                        normalState = null;
                        if (fittedState != null) applyEdgeToEdge(getActivity().getWindow());
                    } catch (Exception restoreError) {
                        // Retain the snapshot so exit can retry restoration after a partial failure.
                        e.addSuppressed(restoreError);
                    }
                }
                call.reject("enter immersive failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void exit(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                Window window = getActivity().getWindow();
                if (normalState != null) {
                    normalState.restore(window);
                    normalState = null;
                }
                if (fittedState != null) applyEdgeToEdge(window);
                else reapplyAppearance(window);
                // An immediate result may precede layout; insetsChanged supplies settled geometry.
                ViewCompat.requestApplyInsets(window.getDecorView());
                call.resolve(readInsets(false, fittedState != null));
            } catch (Exception e) {
                call.reject("exit immersive failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(readInsets()));
    }

    /** Only the current wide landscape tablet studio may own these independent features. */
    static boolean tabletLandscapeEligible(int orientation, int smallestWidth, int width) {
        return orientation == Configuration.ORIENTATION_LANDSCAPE && smallestWidth >= 600 && width >= 1024;
    }

    // Use the same stable bounds as the web presentation. A keyboard-shortened
    // layout must never turn an ordinary tall phone into a wide cover.
    static boolean foldWindowEligible(int width, int height) {
        if (width < 380 || width >= 1024) return false;
        int shortSide = Math.min(width, height);
        int longSide = Math.max(width, height);
        if (shortSide >= 600) return width * 100 >= height * 85;
        return shortSide >= 380 && longSide >= 540 && longSide * 100 >= shortSide * 125
                && longSide * 100 <= shortSide * (shortSide >= 480 ? 185 : 165);
    }

    static String foldWindowLayout(int width, int height) {
        if (!foldWindowEligible(width, height)) return "none";
        return Math.min(width, height) >= 600 ? "regular" : "compact";
    }

    private String foldDisplayLayout() {
        Activity activity = getActivity();
        if (activity == null || activity.isInMultiWindowMode()) return "none";
        // Layout and IME callbacks can run several times per frame. Window
        // metrics are stable until a configuration or window size change.
        View decor = activity.getWindow().getDecorView();
        if (cachedFoldLayout == null || foldDecorWidth != decor.getWidth() || foldDecorHeight != decor.getHeight()) {
            foldDecorWidth = decor.getWidth();
            foldDecorHeight = decor.getHeight();
            cachedFoldLayout = measureFoldLayout(activity);
        }
        return cachedFoldLayout;
    }

    @SuppressWarnings("deprecation")
    private String measureFoldLayout(Activity activity) {
        float density = activity.getResources().getDisplayMetrics().density;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.graphics.Rect bounds = activity.getWindowManager().getCurrentWindowMetrics().getBounds();
            return foldWindowLayout(Math.round(bounds.width() / density), Math.round(bounds.height() / density));
        }
        // Configuration on older releases excludes visible bars. Hiding a bar
        // must not change eligibility on the next configuration update.
        android.util.DisplayMetrics display = new android.util.DisplayMetrics();
        activity.getWindowManager().getDefaultDisplay().getRealMetrics(display);
        return foldWindowLayout(Math.round(display.widthPixels / density), Math.round(display.heightPixels / density));
    }

    private Configuration activePresentationWindow() {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed() || presentationPaused
                || fittedState == null || normalState != null) return null;
        return activity.getResources().getConfiguration();
    }

    /** Status-only presentation, separate from the reader's full immersive lease. */
    @PluginMethod public void setTabletStudioStatus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            tabletStatusRequested = Boolean.TRUE.equals(call.getBoolean("enabled"));
            refreshTabletPresentation(getActivity().getWindow());
            call.resolve(readTabletStatus(null));
        });
    }

    /** The responsive app shell owns just the top bar. Older web clients never request it. */
    @PluginMethod public void setFoldStatus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            foldStatusRequested = Boolean.TRUE.equals(call.getBoolean("enabled"));
            refreshTabletPresentation(getActivity().getWindow(), foldStatusRequested);
            call.resolve(readTabletStatus(null));
        });
    }

    /** A real IME overlap, not an estimated keyboard height. Android 11+ has native progress insets. */
    @PluginMethod public void setStudioCenterImeOverlay(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            centerImeRequested = Boolean.TRUE.equals(call.getBoolean("enabled"));
            refreshTabletPresentation(getActivity().getWindow());
            call.resolve(readInsets());
        });
    }

    private void refreshTabletPresentation(Window window) {
        refreshTabletPresentation(window, false);
    }

    private void refreshTabletPresentation(Window window, boolean reenter) {
        Configuration config = activePresentationWindow();
        boolean eligible = config != null && tabletLandscapeEligible(config.orientation,
                config.smallestScreenWidthDp, config.screenWidthDp);
        boolean nextOverlay = eligible && centerImeRequested && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R;
        if (nextOverlay != centerImeOverlay) {
            centerImeOverlay = nextOverlay;
            edgeLayout().setCenterImeOverlay(nextOverlay);
        }

        WindowInsetsCompat current = ViewCompat.getRootWindowInsets(window.getDecorView());
        boolean nextFold = foldStatusRequested && config != null && current != null
                && !"none".equals(foldDisplayLayout());
        boolean nextStatus = nextFold || (eligible && tabletStatusRequested && current != null);
        boolean foldChanged = nextFold != foldStatusActive;
        foldStatusActive = nextFold;
        if (foldChanged) {
            if (nextFold) foldSignals.start(getContext(), () -> publishTabletStatus(null));
            else foldSignals.stop();
        }
        if (nextStatus == tabletStatusActive) {
            // The system can restore its bar after onResume. Reclaim only
            // on entry/focus, never in response to every inset or user swipe.
            if (nextFold && reenter && current.isVisible(WindowInsetsCompat.Type.statusBars())) {
                tabletStatusOwned = true;
                WindowCompat.getInsetsController(window, window.getDecorView()).hide(WindowInsetsCompat.Type.statusBars());
                ViewCompat.requestApplyInsets(window.getDecorView());
            }
            if (foldChanged) {
                tabletTransport = readTabletTransport();
                publishTabletStatus(current);
            }
            return;
        }
        tabletStatusActive = nextStatus;
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        if (nextStatus) {
            // A quick pause/resume can still report the hidden frame from
            // before show(). Cancel that pending show for a new fold request.
            tabletStatusOwned = nextFold || current.isVisible(WindowInsetsCompat.Type.statusBars());
            try {
                startTabletStatusObservation();
                if (tabletStatusOwned) controller.hide(WindowInsetsCompat.Type.statusBars());
            } catch (RuntimeException error) {
                Log.e("ImmersiveMode", "Tablet status observation unavailable", error);
                tabletStatusRequested = false;
                foldStatusRequested = false;
                foldStatusActive = false;
                foldSignals.stop();
                tabletStatusActive = false;
                tabletStatusOwned = false;
                stopTabletStatusObservation();
            }
        } else {
            // Reader entry owns all bars and restores its own WindowState on exit.
            if (tabletStatusOwned && normalState == null) controller.show(WindowInsetsCompat.Type.statusBars());
            tabletStatusOwned = false;
            stopTabletStatusObservation();
        }
        publishTabletStatus(current);
    }

    private void readTabletBattery(Intent intent) {
        if (intent == null) return;
        int level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
        tabletBatteryLevel = level >= 0 && scale > 0 && level <= scale
                ? Math.round(100f * level / scale) : null;
        int plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1);
        int status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN);
        tabletCharging = status == BatteryManager.BATTERY_STATUS_UNKNOWN ? null
                : status == BatteryManager.BATTERY_STATUS_CHARGING
                  || (status == BatteryManager.BATTERY_STATUS_FULL && plugged > 0);
    }

    private void startTabletStatusObservation() {
        Context context = getContext();
        IntentFilter filter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
        Intent initial = Build.VERSION.SDK_INT >= 33
                ? context.registerReceiver(tabletBatteryReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
                : context.registerReceiver(tabletBatteryReceiver, filter);
        tabletBatteryRegistered = true;
        readTabletBattery(initial);
        tabletConnectivity = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (tabletConnectivity != null) {
            ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
                private void changed() {
                    Activity activity = getActivity();
                    if (activity != null) activity.runOnUiThread(() -> {
                        if (!tabletStatusActive) return;
                        tabletTransport = readTabletTransport();
                        publishTabletStatus(null);
                    });
                }
                @Override public void onAvailable(Network network) { changed(); }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) { changed(); }
                @Override public void onLost(Network network) { changed(); }
            };
            tabletConnectivity.registerDefaultNetworkCallback(callback);
            tabletNetworkCallback = callback;
            tabletTransport = readTabletTransport();
        }
    }

    private void stopTabletStatusObservation() {
        if (tabletBatteryRegistered) {
            getContext().unregisterReceiver(tabletBatteryReceiver);
            tabletBatteryRegistered = false;
        }
        if (tabletConnectivity != null && tabletNetworkCallback != null) {
            tabletConnectivity.unregisterNetworkCallback(tabletNetworkCallback);
        }
        tabletConnectivity = null;
        tabletNetworkCallback = null;
        tabletBatteryLevel = null;
        tabletCharging = null;
        tabletTransport = "unknown";
    }

    private String readTabletTransport() {
        if (foldStatusActive) foldSignals.updateWifi(null);
        if (tabletConnectivity == null) return "unknown";
        Network active = tabletConnectivity.getActiveNetwork();
        if (active == null) return "offline";
        NetworkCapabilities caps = tabletConnectivity.getNetworkCapabilities(active);
        if (caps == null) return "unknown";
        boolean wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
        boolean cellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
        boolean ethernet = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
        if ((wifi ? 1 : 0) + (cellular ? 1 : 0) + (ethernet ? 1 : 0) > 1) return "unknown";
        if (foldStatusActive && wifi) foldSignals.updateWifi(caps);
        return wifi ? "wifi" : cellular ? "cellular" : ethernet ? "ethernet" : "other";
    }

    private JSObject readTabletStatus(WindowInsetsCompat sample) {
        WindowInsetsCompat current = sample != null ? sample : ViewCompat.getRootWindowInsets(getActivity().getWindow().getDecorView());
        JSObject status = new JSObject();
        status.put("active", tabletStatusActive);
        status.put("statusBarHidden", tabletStatusActive && current != null
                && !current.isVisible(WindowInsetsCompat.Type.statusBars()));
        status.put("batteryLevel", tabletBatteryLevel != null ? tabletBatteryLevel : JSONObject.NULL);
        status.put("charging", tabletCharging != null ? tabletCharging : JSONObject.NULL);
        status.put("transport", tabletStatusActive ? tabletTransport : "unknown");
        if (foldStatusActive) {
            status.put("fold", true);
            status.put("cellularLevel", foldSignals.cellular() == null ? JSONObject.NULL : foldSignals.cellular());
            status.put("wifiLevel", foldSignals.wifi() == null ? JSONObject.NULL : foldSignals.wifi());
        }
        return status;
    }

    private void publishTabletStatus(WindowInsetsCompat sample) {
        if (getActivity() == null || getActivity().isDestroyed()) return;
        JSObject result = readTabletStatus(sample);
        String serialized = result.toString();
        if (!serialized.equals(lastTabletStatus)) {
            lastTabletStatus = serialized;
            notifyListeners("tabletStudioStatusChanged", result);
        }
    }

    private void onLayoutInsets(WindowInsetsCompat insets) {
        // Normal phone, reader and other pages continue to use the original
        // global-layout observer; only the tablet features need this channel.
        if (!tabletStatusRequested && !foldStatusRequested && !tabletStatusActive && !centerImeRequested && !centerImeOverlay) return;
        if (getActivity() == null || getActivity().isDestroyed()) return;
        refreshTabletPresentation(getActivity().getWindow());
        publishTabletStatus(insets);
        publishInsets(insets);
    }

    private void applyImmersive(Window window) {
        if (fittedState != null) edgeLayout().setPresentation(true, true);
        layoutAtWindowEdges(window);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
        ViewCompat.requestApplyInsets(window.getDecorView());
    }

    private static void layoutAtWindowEdges(Window window) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attrs);
        }
        WindowCompat.setDecorFitsSystemWindows(window, false);
    }

    private JSObject readInsets() {
        return readInsets(false);
    }

    private JSObject readInsets(boolean stableMeasurement) {
        return readInsets(stableMeasurement, false);
    }

    private JSObject readInsets(boolean stableMeasurement, boolean useTargetGeometry) {
        return readInsets(stableMeasurement, useTargetGeometry, null);
    }

    private JSObject readInsets(boolean stableMeasurement, boolean useTargetGeometry, WindowInsetsCompat sample) {
        View decor = getActivity().getWindow().getDecorView();
        View webView = getBridge().getWebView();
        WindowInsetsCompat insets = sample != null ? sample : ViewCompat.getRootWindowInsets(decor);
        boolean immersive = normalState != null;
        Insets safe = Insets.NONE;
        if (insets != null) {
            // Unlike visible insets, these stay valid after hiding bars and on repeated enter.
            safe = immersive || useTargetGeometry ? insets.getInsetsIgnoringVisibility(EdgeToEdgeLayout.SYSTEM_SAFE_AREA)
                    : insets.getInsets(EdgeToEdgeLayout.SYSTEM_SAFE_AREA);
        }
        int[] decorPosition = new int[2];
        int[] webPosition = new int[2];
        decor.getLocationInWindow(decorPosition);
        webView.getLocationInWindow(webPosition);
        float density = getActivity().getResources().getDisplayMetrics().density;
        int rightSpace = decorPosition[0] + decor.getWidth() - webPosition[0] - webView.getWidth();
        int bottomSpace = decorPosition[1] + decor.getHeight() - webPosition[1] - webView.getHeight();
        int leftSpace = webPosition[0] - decorPosition[0];
        int topSpace = webPosition[1] - decorPosition[1];
        if (useTargetGeometry) {
            topSpace = 0;
            leftSpace = immersive ? 0 : safe.left;
            rightSpace = immersive ? 0 : safe.right;
            bottomSpace = insets == null || centerImeOverlay ? 0 : insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        }
        JSObject result = new JSObject();
        result.put("top", ImmersiveInsets.remaining(safe.top, topSpace, density, stableMeasurement));
        result.put("left", ImmersiveInsets.remaining(safe.left, leftSpace, density, stableMeasurement));
        result.put("right", ImmersiveInsets.remaining(safe.right, rightSpace, density, stableMeasurement));
        result.put("bottom", ImmersiveInsets.remaining(safe.bottom, bottomSpace, density, stableMeasurement));
        result.put("immersive", immersive);
        result.put("edgeToEdge", fittedState != null);
        // Report the window class even before status-bar ownership is requested.
        // A landscape cutout can make the WebView narrower than the display.
        result.put("foldLayout", foldDisplayLayout());
        result.put("measurement", stableMeasurement ? "stable" : "remaining");
        int ime = insets == null ? 0 : insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        result.put("studioCenterImeOverlay", centerImeOverlay);
        result.put("imeBottom", centerImeOverlay ? ImmersiveInsets.remaining(ime, bottomSpace, density) : 0);
        result.put("imeVisible", insets != null && insets.isVisible(WindowInsetsCompat.Type.ime()));
        return result;
    }

    private void publishInsets() {
        // The global layout observer sees the final inset before animation
        // progress. In tablet-overlay mode the layout callback owns those frames.
        if (centerImeOverlay && edgeLayout().isCenterImeAnimating()) return;
        publishInsets(null);
    }

    private void publishInsets(WindowInsetsCompat sample) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed() || getBridge() == null) return;
        Window window = activity.getWindow();
        if (window == null || window.getDecorView() != observedDecor) return;
        View decor = window.getDecorView();
        View webView = getBridge().getWebView();
        View parent = webView != null && webView.getParent() instanceof View ? (View) webView.getParent() : null;
        // A global-layout callback is observation, not an explicit bridge call:
        // detached/reparented/unfinished trees must not throw or publish stale geometry.
        if (!geometryReady(decor, webView, parent)) return;
        WindowInsetsCompat insets = sample != null ? sample : ViewCompat.getRootWindowInsets(decor);
        if (insets == null) return;
        // The core SystemBars fallback may retain raw bar padding from the
        // edge-to-edge reading layout after the window starts fitting again.
        // Observe settled geometry without replacing its insets/IME listener.
        if (fittedState == null && normalState == null && Build.VERSION.SDK_INT >= 35
                && "css".equals(getBridge().getConfig().getPluginConfiguration("SystemBars")
                        .getString("insetsHandling", "css"))) {
            // Padding schedules another layout. Do not label the old WebView
            // rectangle as settled; the next global layout publishes it.
            if (reconcileFittedPadding(decor, webView, parent, insets)) return;
        }
        JSObject result = readInsets(false, false, insets);
        String serialized = result.toString();
        if (!serialized.equals(lastInsets)) {
            lastInsets = serialized;
            notifyListeners("insetsChanged", result);
        }
    }

    /** Geometry is in physical pixels. Only core's identifiable bar padding is adjusted. */
    static boolean reconcileFittedPadding(View decor, View webView, View parent, WindowInsetsCompat insets) {
        if (insets == null || !geometryReady(decor, webView, parent)) return false;
        Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        int[] root = new int[2], content = new int[2];
        decor.getLocationInWindow(root);
        parent.getLocationInWindow(content);
        int left = FittedSystemBarPadding.remaining(parent.getPaddingLeft(), bars.left, content[0] - root[0], false);
        int top = FittedSystemBarPadding.remaining(parent.getPaddingTop(), bars.top, content[1] - root[1], false);
        int right = FittedSystemBarPadding.remaining(parent.getPaddingRight(), bars.right,
                root[0] + decor.getWidth() - content[0] - parent.getWidth(), false);
        int bottom = FittedSystemBarPadding.remaining(parent.getPaddingBottom(), bars.bottom,
                root[1] + decor.getHeight() - content[1] - parent.getHeight(), insets.isVisible(WindowInsetsCompat.Type.ime()));
        if (left == parent.getPaddingLeft() && top == parent.getPaddingTop()
                && right == parent.getPaddingRight() && bottom == parent.getPaddingBottom()) return false;
        if (parent.isPaddingRelative()) {
            boolean rtl = parent.getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
            parent.setPaddingRelative(rtl ? right : left, top, rtl ? left : right, bottom);
        } else parent.setPadding(left, top, right, bottom);
        return true;
    }

    static boolean geometryReady(View decor, View webView, View parent) {
        if (decor == null || webView == null || parent == null || webView.getParent() != parent) return false;
        for (View view : new View[] {decor, webView, parent}) {
            if (!ViewCompat.isAttachedToWindow(view) || !ViewCompat.isLaidOut(view) || view.isLayoutRequested()
                    || view.getWidth() <= 0 || view.getHeight() <= 0 || view.getWindowToken() == null
                    || !view.getWindowToken().equals(decor.getWindowToken())) return false;
        }
        View ancestor = parent;
        while (ancestor != decor) {
            if (!(ancestor.getParent() instanceof View)) return false;
            ancestor = (View) ancestor.getParent();
        }
        return true;
    }

    @Override
    protected void handleOnResume() {
        presentationPaused = false;
        refreshWindowPresentation();
    }

    @Override
    protected void handleOnPause() {
        presentationPaused = true;
        refreshTabletPresentation(getActivity().getWindow());
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        refreshWindowPresentation();
    }

    private void refreshWindowPresentation() {
        cachedFoldLayout = null;
        Window window = getActivity().getWindow();
        if (normalState != null) applyImmersive(window);
        else ViewCompat.requestApplyInsets(window.getDecorView());
        refreshTabletPresentation(window, true);
        scheduleAppearanceRefresh();
    }

    @Override
    protected void handleOnDestroy() {
        if (observedDecor != null && observedDecor.getViewTreeObserver().isAlive()) {
            observedDecor.getViewTreeObserver().removeOnGlobalLayoutListener(layoutListener);
            observedDecor.getViewTreeObserver().removeOnWindowFocusChangeListener(focusListener);
        }
        observedDecor = null;
        edgeLayout().setInsetsObserver(null);
        desiredAppearance = null;
        appearanceWindow = null;
        resetDocumentPresentation();
    }

    @SuppressWarnings("deprecation")
    private static final class BarAppearance {
        final int color;
        final boolean dark;
        final int navigationColor;
        final boolean navigationDark;
        final boolean studio;

        BarAppearance(int color, boolean dark, int navigationColor, boolean navigationDark, boolean studio) {
            this.color = color;
            this.dark = dark;
            this.navigationColor = navigationColor;
            this.navigationDark = navigationDark;
            this.studio = studio;
        }

        void apply(Window window, View webViewParent, boolean edgeToEdge) {
            int background = edgeToEdge
                    ? SystemBarAppearancePolicy.edgeNavigationColor(Build.VERSION.SDK_INT, navigationDark, studio)
                    : navigationColor;
            SystemBarAppearanceTransaction.apply(color, dark, new BarTarget(window, edgeToEdge, background, navigationDark),
                    new CanvasTarget(window.getDecorView()), new CanvasTarget(webViewParent));
        }
    }

    @SuppressWarnings("deprecation")
    private static final class BarTarget implements SystemBarAppearanceTransaction.Part {
        private final Window window;
        private final boolean edgeToEdge;
        private final int navigationColor;
        private final boolean navigationDark;
        private static final int FITTED_BAR_FLAGS = WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS
                | WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS;
        private static final int BAR_FLAGS = FITTED_BAR_FLAGS | WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION;

        BarTarget(Window window, boolean edgeToEdge, int navigationColor, boolean navigationDark) {
            this.window = window;
            this.edgeToEdge = edgeToEdge;
            this.navigationColor = navigationColor;
            this.navigationDark = navigationDark;
        }

        @Override public Runnable snapshot() {
            int oldFlags = window.getAttributes().flags;
            int oldStatus = window.getStatusBarColor();
            int oldNavigation = window.getNavigationBarColor();
            int oldDivider = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? window.getNavigationBarDividerColor() : Color.TRANSPARENT;
            boolean oldStatusContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isStatusBarContrastEnforced();
            boolean oldNavigationContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isNavigationBarContrastEnforced();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            boolean oldLightStatus = controller.isAppearanceLightStatusBars();
            boolean oldLightNavigation = controller.isAppearanceLightNavigationBars();
            return () -> {
                Runnable[] restores = { () -> controller.setAppearanceLightNavigationBars(oldLightNavigation),
                        () -> controller.setAppearanceLightStatusBars(oldLightStatus),
                        () -> window.setNavigationBarColor(oldNavigation), () -> window.setStatusBarColor(oldStatus),
                        () -> {
                            if (edgeToEdge && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) window.setNavigationBarDividerColor(oldDivider);
                        },
                        () -> {
                            if (edgeToEdge && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.setStatusBarContrastEnforced(oldStatusContrast);
                        },
                        () -> {
                            if (edgeToEdge && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.setNavigationBarContrastEnforced(oldNavigationContrast);
                        },
                        () -> window.setFlags(oldFlags, BAR_FLAGS) };
                SystemBarAppearanceTransaction.restore(restores, restores.length, null);
            };
        }

        @Override public void apply(int color, boolean dark) {
            // setFlags dispatches a window update even if the mask is already correct.
            int mask = edgeToEdge ? BAR_FLAGS : FITTED_BAR_FLAGS;
            int flags = WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS;
            if ((window.getAttributes().flags & mask) != flags) window.setFlags(flags, mask);
            window.setStatusBarColor(edgeToEdge ? Color.TRANSPARENT : color);
            // API 24–25 cannot use dark navigation buttons on a light surface.
            boolean needsBlack = !edgeToEdge && Build.VERSION.SDK_INT < Build.VERSION_CODES.O && !navigationDark;
            window.setNavigationBarColor(needsBlack ? Color.BLACK : navigationColor);
            if (edgeToEdge && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) window.setNavigationBarDividerColor(Color.TRANSPARENT);
            if (edgeToEdge && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // The WebView owns the entire background below visible system controls.
                // A system contrast scrim would split that surface at the bottom edge.
                window.setStatusBarContrastEnforced(false);
                window.setNavigationBarContrastEnforced(false);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!navigationDark);
        }
    }

    /** Never mutate an attached ColorDrawable: SystemBars may repaint it after capture. */
    static final class CanvasTarget implements SystemBarAppearanceTransaction.Part {
        private final View view;
        CanvasTarget(View view) { this.view = view; }

        @Override public Runnable snapshot() {
            Drawable background = view.getBackground();
            Drawable.ConstantState state = background == null ? null : background.getConstantState();
            Drawable saved = state == null ? background : state.newDrawable(view.getResources()).mutate();
            if (saved != null && background != null) {
                saved.setBounds(background.getBounds());
                saved.setState(background.getState().clone());
                saved.setLevel(background.getLevel());
            }
            return () -> setBackgroundPreservingPadding(saved);
        }

        @Override public void apply(int color, boolean dark) {
            // On resume the existing canvas usually already has the requested color.
            Drawable background = view.getBackground();
            if (background instanceof ColorDrawable solid && solid.getColor() == color
                    && solid.getColorFilter() == null && view.getBackgroundTintList() == null) return;
            setBackgroundPreservingPadding(new ColorDrawable(color));
        }

        private void setBackgroundPreservingPadding(Drawable background) {
            int left = view.getPaddingLeft(), top = view.getPaddingTop();
            int right = view.getPaddingRight(), bottom = view.getPaddingBottom();
            boolean relative = view.isPaddingRelative();
            int start = view.getPaddingStart(), end = view.getPaddingEnd();
            try { view.setBackground(background); }
            finally {
                // setBackground can adopt a special drawable's own padding. Undo only
                // that incidental change, preserving the CURRENT insets/IME padding.
                if (view.getPaddingLeft() != left || view.getPaddingTop() != top
                        || view.getPaddingRight() != right || view.getPaddingBottom() != bottom
                        || view.isPaddingRelative() != relative) {
                    if (relative) view.setPaddingRelative(start, top, end, bottom);
                    else view.setPadding(left, top, right, bottom);
                }
            }
        }
    }

    /** Only window presentation is restored; never replace softInputMode or unrelated flags. */
    @SuppressWarnings("deprecation")
    private static final class WindowState {
        private static final int LEGACY_LAYOUT_FLAGS = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
        final int legacyLayoutFlags;
        final boolean decorFits;
        final int barFlags;
        final int cutoutMode;
        final int statusBarColor;
        final int navigationBarColor;
        final int navigationBarDividerColor;
        final boolean statusBarContrast;
        final boolean navigationBarContrast;
        final boolean lightStatusBars;
        final boolean lightNavigationBars;
        final int behavior;
        final Runnable restoreCanvas;
        final Window owner;

        WindowState(Window window, View webViewParent, boolean decorFits) {
            owner = window;
            this.decorFits = decorFits;
            barFlags = window.getAttributes().flags & BarTarget.BAR_FLAGS;
            restoreCanvas = SystemBarAppearanceTransaction.snapshot(new CanvasTarget(window.getDecorView()), new CanvasTarget(webViewParent));
            legacyLayoutFlags = window.getDecorView().getSystemUiVisibility() & LEGACY_LAYOUT_FLAGS;
            cutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? window.getAttributes().layoutInDisplayCutoutMode : 0;
            statusBarColor = window.getStatusBarColor();
            navigationBarColor = window.getNavigationBarColor();
            navigationBarDividerColor = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? window.getNavigationBarDividerColor() : 0;
            statusBarContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isStatusBarContrastEnforced();
            navigationBarContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isNavigationBarContrastEnforced();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            lightStatusBars = controller.isAppearanceLightStatusBars();
            lightNavigationBars = controller.isAppearanceLightNavigationBars();
            behavior = controller.getSystemBarsBehavior();
        }

        void restore(Window window) {
            if (window != owner) return;
            Runnable restoreWindow = () -> {
            WindowCompat.setDecorFitsSystemWindows(window, decorFits);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams attrs = window.getAttributes();
                attrs.layoutInDisplayCutoutMode = cutoutMode;
                window.setAttributes(attrs);
                window.setNavigationBarDividerColor(navigationBarDividerColor);
            }
            window.setFlags(barFlags, BarTarget.BAR_FLAGS);
            window.setStatusBarColor(statusBarColor);
            window.setNavigationBarColor(navigationBarColor);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setStatusBarContrastEnforced(statusBarContrast);
                window.setNavigationBarContrastEnforced(navigationBarContrast);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(lightStatusBars);
            controller.setAppearanceLightNavigationBars(lightNavigationBars);
            controller.setSystemBarsBehavior(behavior);
            controller.show(WindowInsetsCompat.Type.systemBars());
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                View decor = window.getDecorView();
                decor.setSystemUiVisibility((decor.getSystemUiVisibility() & ~LEGACY_LAYOUT_FLAGS) | legacyLayoutFlags);
            }
            ViewCompat.requestApplyInsets(window.getDecorView());
            };
            // A drawable failure must not prevent the established window-layout
            // restoration, and a window error must not skip either canvas rollback.
            Runnable[] restores = { restoreCanvas, restoreWindow };
            SystemBarAppearanceTransaction.restore(restores, restores.length, null);
        }
    }
}

/** Pure geometry shared by all four edges; no device names, screen-height guesses or IME. */
final class ImmersiveInsets {
    private ImmersiveInsets() {}

    static int remaining(int safeInset, int nativeSpace, float density) {
        return remaining(safeInset, nativeSpace, density, false);
    }

    static int remaining(int safeInset, int nativeSpace, float density, boolean stableMeasurement) {
        int reserved = stableMeasurement ? 0 : Math.max(0, nativeSpace);
        return Math.round(Math.max(0, safeInset - reserved) / density);
    }
}

/** Android 16 disables opt-out by TARGET SDK, not just the device API level. */
final class SystemBarAppearancePolicy {
    private SystemBarAppearancePolicy() {}
    static int edgeNavigationColor(int deviceSdk, boolean navigationDark, boolean studio) {
        // API 26 supports dark icons at runtime. Only the studio opts in on this SDK.
        int darkIconStart = studio ? Build.VERSION_CODES.O : Build.VERSION_CODES.O_MR1;
        return deviceSdk < darkIconStart && !navigationDark ? 0x99000000 : Color.TRANSPARENT;
    }
    static boolean canColor(int deviceSdk, int targetSdk, boolean optOut) {
        return deviceSdk < 35 || targetSdk < 35 || (optOut && (deviceSdk < 36 || targetSdk < 36));
    }
    static boolean validColor(String color) {
        return color != null && color.matches("#[0-9a-fA-F]{6}");
    }
}
