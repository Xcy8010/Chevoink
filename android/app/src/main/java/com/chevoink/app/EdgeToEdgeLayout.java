package com.chevoink.app;

import android.content.Context;
import android.util.AttributeSet;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

/** Adapts insets before Capacitor's WebView-parent listener, leaving Keyboard's listener intact. */
public class EdgeToEdgeLayout extends FrameLayout {
    static final int SYSTEM_SAFE_AREA = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
    private boolean enabled;
    private boolean immersive;
    private boolean centerImeOverlay;
    private WindowInsetsCompat latestInsets;
    private Consumer<WindowInsetsCompat> insetObserver;
    private final Set<WindowInsetsAnimationCompat> imeAnimations = new HashSet<>();

    public EdgeToEdgeLayout(Context context, AttributeSet attrs) {
        super(context, attrs);
        ViewCompat.setOnApplyWindowInsetsListener(this, (view, insets) -> applyInsets(insets));
    }

    private void observeImeAnimation() {
        ViewCompat.setWindowInsetsAnimationCallback(this,
                new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            @Override public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
                if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) imeAnimations.add(animation);
            }
            @NonNull @Override public WindowInsetsCompat onProgress(@NonNull WindowInsetsCompat insets,
                    @NonNull List<WindowInsetsAnimationCompat> runningAnimations) {
                if (centerImeOverlay) notifyInsets(insets);
                return insets;
            }
            @Override public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                if (imeAnimations.remove(animation) && !isCenterImeAnimating() && latestInsets != null) {
                    notifyInsets(latestInsets);
                }
            }
        });
    }

    void setInsetsObserver(Consumer<WindowInsetsCompat> observer) { insetObserver = observer; }

    private void notifyInsets(WindowInsetsCompat insets) {
        if (insetObserver != null) insetObserver.accept(insets);
    }

    boolean isCenterImeAnimating() { return centerImeOverlay && !imeAnimations.isEmpty(); }

    void setPresentation(boolean enabled, boolean immersive) {
        this.enabled = enabled;
        this.immersive = immersive;
        if (!enabled) {
            setCenterImeOverlay(false);
            setPadding(0, 0, 0, 0);
        }
        ViewCompat.requestApplyInsets(this);
    }

    void setCenterImeOverlay(boolean overlay) {
        if (centerImeOverlay == overlay) return;
        centerImeOverlay = overlay;
        if (overlay) observeImeAnimation();
        else {
            imeAnimations.clear();
            ViewCompat.setWindowInsetsAnimationCallback(this, null);
        }
        if (enabled && latestInsets != null) updatePadding(latestInsets);
        ViewCompat.requestApplyInsets(this);
    }

    private void updatePadding(WindowInsetsCompat insets) {
        Insets safe = insets.getInsets(SYSTEM_SAFE_AREA);
        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        // A tablet center composer consumes the measured IME overlay locally;
        // all other screens keep the established physically fitted WebView.
        int left = immersive ? 0 : safe.left;
        int right = immersive ? 0 : safe.right;
        int bottom = centerImeOverlay ? 0 : ime;
        if (getPaddingLeft() != left || getPaddingTop() != 0 || getPaddingRight() != right
                || getPaddingBottom() != bottom) setPadding(left, 0, right, bottom);
    }

    WindowInsetsCompat applyInsets(WindowInsetsCompat insets) {
        latestInsets = insets;
        if (!enabled) return insets;
        updatePadding(insets);
        // Android reports the final inset before the animation starts. In
        // overlay mode publish actual progress instead, avoiding an early jump.
        if (!isCenterImeAnimating()) notifyInsets(insets);

        // Core SystemBars would otherwise pad the WebView parent on older WebViews.
        // The bridge publishes overlay safety to CSS; IME is reserved above or in the center.
        return new WindowInsetsCompat.Builder(insets)
                .setDisplayCutout(null)
                .setInsets(SYSTEM_SAFE_AREA | WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setInsetsIgnoringVisibility(SYSTEM_SAFE_AREA, Insets.NONE)
                .build();
    }
}