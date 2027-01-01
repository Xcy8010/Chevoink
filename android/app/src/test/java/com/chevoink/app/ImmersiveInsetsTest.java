package com.chevoink.app;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertFalse;
import android.content.res.Configuration;

public class ImmersiveInsetsTest {
    @Test public void foldLayoutUsesTheFullWindowInBothRotations() {
        assertEquals("regular", ImmersiveModePlugin.foldWindowLayout(712, 800));
        assertEquals("regular", ImmersiveModePlugin.foldWindowLayout(800, 712));
        assertEquals("none", ImmersiveModePlugin.foldWindowLayout(346, 802));
        assertEquals("none", ImmersiveModePlugin.foldWindowLayout(802, 346));
        assertEquals("compact", ImmersiveModePlugin.foldWindowLayout(466, 678));
        assertEquals("compact", ImmersiveModePlugin.foldWindowLayout(678, 466));
        assertEquals("none", ImmersiveModePlugin.foldWindowLayout(800, 1280));
        assertEquals("none", ImmersiveModePlugin.foldWindowLayout(1280, 800));
    }

    @Test public void statusRingRequiresAnUnfoldedOrComparableWindow() {
        assertTrue(ImmersiveModePlugin.foldWindowEligible(784, 870));
        assertTrue(ImmersiveModePlugin.foldWindowEligible(870, 784));
        assertTrue(ImmersiveModePlugin.foldWindowEligible(890, 626));
        assertTrue(ImmersiveModePlugin.foldWindowEligible(600, 480));
        assertFalse(ImmersiveModePlugin.foldWindowEligible(599, 610));
        assertFalse(ImmersiveModePlugin.foldWindowEligible(844, 390));
        assertFalse(ImmersiveModePlugin.foldWindowEligible(626, 890));
        assertFalse(ImmersiveModePlugin.foldWindowEligible(1024, 820));
        assertFalse(ImmersiveModePlugin.foldWindowEligible(0, 0));
    }

    @Test public void invalidSignalLevelsAreNeverAdvertisedAsRealBars() {
        assertEquals(null, FoldSignals.cellularBars(-1));
        assertEquals(Integer.valueOf(0), FoldSignals.cellularBars(0));
        assertEquals(Integer.valueOf(4), FoldSignals.cellularBars(4));
        assertEquals(null, FoldSignals.cellularBars(5));
    }

    @Test public void wideCoverInBothRotationsExcludesRegularPhonesAndNarrowFoldCovers() {
        int[][] covers = {{466, 678}, {421, 616}, {438, 642}, {500, 860}};
        for (int[] size : covers) {
            assertTrue(ImmersiveModePlugin.foldWindowEligible(size[0], size[1]));
            assertTrue(ImmersiveModePlugin.foldWindowEligible(size[1], size[0]));
        }
        int[][] phones = {{390, 844}, {412, 890}, {360, 840}, {414, 736}, {375, 667}, {360, 530}};
        for (int[] size : phones) {
            assertFalse(ImmersiveModePlugin.foldWindowEligible(size[0], size[1]));
            assertFalse(ImmersiveModePlugin.foldWindowEligible(size[1], size[0]));
        }
    }

    @Test public void stableMeasurementPreservesLegacyEnterBeforeLayout() {
        assertEquals(44, ImmersiveInsets.remaining(132, 132, 3f, true));
        assertEquals(0, ImmersiveInsets.remaining(132, 132, 3f, false));
    }

    @Test public void normalWebViewDoesNotReserveSystemBarTwice() {
        assertEquals(0, ImmersiveInsets.remaining(132, 132, 3f));
    }

    @Test public void edgeToEdgeWebViewReservesActualInsetInCssPixels() {
        assertEquals(44, ImmersiveInsets.remaining(132, 0, 3f));
    }

    @Test public void partiallyReservedCutoutOnlyAddsUncoveredSpace() {
        assertEquals(16, ImmersiveInsets.remaining(180, 132, 3f));
    }

    @Test public void keyboardResizeDoesNotBecomeBottomSafeArea() {
        assertEquals(0, ImmersiveInsets.remaining(72, 900, 3f));
    }

    @Test public void landscapeCutoutWorksOnEitherSide() {
        assertEquals(36, ImmersiveInsets.remaining(90, 0, 2.5f));
        assertEquals(0, ImmersiveInsets.remaining(90, 90, 2.5f));
    }

    @Test public void negativeViewOffsetDoesNotInflateSystemInset() {
        assertEquals(24, ImmersiveInsets.remaining(60, -20, 2.5f));
    }

    @Test public void tabletPresentationRequiresWideLandscapeAndTabletSmallestWidth() {
        assertTrue(ImmersiveModePlugin.tabletLandscapeEligible(Configuration.ORIENTATION_LANDSCAPE, 800, 1280));
        assertFalse(ImmersiveModePlugin.tabletLandscapeEligible(Configuration.ORIENTATION_PORTRAIT, 800, 1280));
        assertFalse(ImmersiveModePlugin.tabletLandscapeEligible(Configuration.ORIENTATION_LANDSCAPE, 411, 1280));
        assertFalse(ImmersiveModePlugin.tabletLandscapeEligible(Configuration.ORIENTATION_LANDSCAPE, 800, 1000));
    }

    @Test public void bottomImeOverlapNeverInventsAHeightForFloatingKeyboard() {
        assertEquals(328, ImmersiveInsets.remaining(328, 0, 1f));
        assertEquals(154, ImmersiveInsets.remaining(328, 20, 2f));
        assertEquals(0, ImmersiveInsets.remaining(0, 0, 2f));
        assertEquals(0, ImmersiveInsets.remaining(280, 280, 1f));
    }

    @Test public void noInsetNeverInventsNotchPadding() {
        assertEquals(0, ImmersiveInsets.remaining(0, 0, 3f));
    }
}
