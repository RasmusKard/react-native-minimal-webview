package expo.modules.minimalwebview

import android.webkit.ValueCallback
import expo.modules.minimalwebview.PlatformSettings.Target
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PlatformSettingsTest {
  private class Fake {
    val values = mutableListOf<Any?>()
    fun setInt(v: Int) { values += v }
    fun setLong(v: Long) { values += v }
    fun setFloat(v: Float) { values += v }
    fun setDouble(v: Double) { values += v }
    fun setFlag(v: Boolean) { values += v }
    fun setBackForwardCacheEnabled(v: Boolean) { values += v }
    fun setText(v: CharSequence?) { values += v }
    fun setTag(v: Any) { values += v }
    fun setUnsupported(v: Int): Unit = throw UnsupportedOperationException("$v")
    fun setFailing(v: Int): Unit = throw IllegalStateException("boom $v")
    fun getUnsupported(): Int = throw UnsupportedOperationException()
    fun getNaN() = Double.NaN
    var pending: ValueCallback<Boolean>? = null
    fun put(a: String, b: String) { values += "$a=$b" }
    fun put(a: String, b: String, done: ValueCallback<Boolean>?) { values += "$a=$b later"; pending = done }
    fun clear(done: ValueCallback<Boolean>?) { values += "clear"; pending = done }
    var measured: ValueCallback<Double>? = null
    fun measure(done: ValueCallback<Double>?) { measured = done }
    fun echo(v: Any?) = v
  }
  private object FakeCompat {
    @JvmStatic fun setZoom(fake: Fake, v: Int) { fake.values += v }
  }

  private fun set(key: String, value: Any?): Pair<String?, List<Any?>> {
    val fake = Fake()
    val targets = listOf(Target(Fake::class.java, fake, null), Target(FakeCompat::class.java, null, fake))
    val rejected = PlatformSettings { if (it == "settings") targets else null }.apply(mapOf("settings" to mapOf(key to value)))
    return rejected.singleOrNull()?.reason to fake.values
  }

  @Test
  fun coerces() {
    assertEquals(null to listOf(1), set("int", 1.5))
    assertEquals(null to listOf(2L), set("long", 2.0))
    assertEquals(null to listOf(0.5f), set("float", 0.5))
    assertEquals(null to listOf(3.0), set("double", 3))
    assertEquals(null to listOf(true), set("flag", true))
    assertEquals(null to listOf("hi"), set("text", "hi"))
    assertEquals(null to listOf(null), set("text", null))
    assertEquals(null to listOf(listOf(1)), set("tag", listOf(1)))
    assertEquals(null to listOf(2), set("zoom", 2.0))
  }

  @Test
  fun wrapsAnArgbColorIntoAnIntAndRejectsOneOutOfRange() {
    assertEquals(null to listOf(-16777216), set("int", 0xFF000000L.toDouble()))
    assertEquals(null to listOf(-1), set("int", 0xFFFFFFFFL + 0.5))
    assertEquals(null to listOf(Int.MIN_VALUE), set("int", -2147483648.0))
    assertEquals(emptyList<Any?>(), set("int", 0x100000000L.toDouble()).second)
    assertEquals(emptyList<Any?>(), set("int", -2147483649.0).second)
    assertEquals(emptyList<Any?>(), set("int", Double.NaN).second)
    val fake = Fake()
    call(fake, "setInt", 0xFF202020L.toDouble())
    assertEquals(listOf<Any?>(-14671840), fake.values)
  }

  @Test
  fun refusesTurningTheBackForwardCacheOnWithoutNavigationListener() {
    val fake = Fake()
    val settings = PlatformSettings({ false }) { if (it == "settings") listOf(Target(Fake::class.java, fake, null)) else null }
    val rejected = settings.apply(mapOf("settings" to mapOf("backForwardCacheEnabled" to true)))
    assertEquals(listOf("settings.backForwardCacheEnabled"), rejected.map { it.key })
    settings.apply(mapOf("settings" to mapOf("backForwardCacheEnabled" to false)))
    assertEquals(listOf<Any?>(false), fake.values)
    val error = assertThrows(PlatformException::class.java) {
      settings.call("settings.setBackForwardCacheEnabled", listOf(true)) {}
    }
    assertEquals("unavailable", error.code)
    assertEquals(null to listOf(true), set("backForwardCacheEnabled", true))
  }

  private fun rootOf(fake: Fake) = PlatformSettings { if (it == "settings") listOf(Target(Fake::class.java, fake, null)) else null }

  private fun call(fake: Fake, name: String, vararg args: Any?): MutableList<String> {
    val replies = mutableListOf<String>()
    rootOf(fake).call("settings.$name", args.toList()) { replies += it() }
    return replies
  }

  @Test
  fun callPrefersTheOverloadThatTakesTheArgs() {
    val fake = Fake()
    assertEquals(listOf("null"), call(fake, "put", "a", "1"))
    assertEquals(listOf("null"), call(fake, "put", "b", "2", null))
    assertEquals(listOf<Any?>("a=1", "b=2 later"), fake.values)
    assertEquals(null, fake.pending)
  }

  @Test
  fun callAwaitsATrailingValueCallbackLeftOutOfTheArgs() {
    val fake = Fake()
    val replies = call(fake, "clear")
    assertEquals(emptyList<String>(), replies)
    checkNotNull(fake.pending) { "call passed clear no callback" }.onReceiveValue(true)
    assertEquals(listOf("true"), replies)
    call(fake, "measure")
    assertEquals("native_error", code { checkNotNull(fake.measured) { "no callback" }.onReceiveValue(Double.NaN) })
  }

  @Test
  fun callOnlyAddsACallbackForAValueCallbackParameter() {
    assertEquals("not_found", code { call(Fake(), "echo") })
    assertEquals("not_found", code { call(Fake(), "missing") })
  }

  @Test
  fun rejects() {
    val none = emptyList<Any?>()
    assertEquals("no public setter takes a String" to none, set("int", "1"))
    assertEquals("no public setter takes a Boolean" to none, set("int", true))
    assertEquals("no public setter takes a Boolean" to none, set("tag", false))
    assertEquals("no public setter takes a Double" to none, set("flag", 1.0))
    assertEquals("no public setter takes a null" to none, set("int", null))
    assertEquals("no public setter" to none, set("missing", 1))
    assertEquals("not a public setter" to none, set("_int", 1))
    assertEquals("owned by the core" to none, set("webViewClient", 1))
    assertEquals("owned by the core" to none, set("onTouchListener", null))
    assertEquals("owned by the core" to none, set("onScrollChangeListener", null))
    assertEquals(
      "owned by the core: use AndroidWebView.setWebContentsDebuggingEnabled" to none,
      set("webContentsDebuggingEnabled", true)
    )
    assertEquals("not supported by this WebView" to none, set("unsupported", 1))
    assertEquals("failed: java.lang.IllegalStateException: boom 1" to none, set("failing", 1))
  }

  private fun code(body: () -> Unit) = assertThrows(PlatformException::class.java, body).code

  @Test
  fun getAndCallCodes() {
    val fake = Fake()
    val settings = rootOf(fake)
    val replies = mutableListOf<String>()
    settings.call("settings.setInt", listOf(1)) { replies += it() }
    assertEquals(listOf("null"), replies)
    assertEquals(listOf<Any?>(1), fake.values)
    assertEquals("not_found", code { settings.get("settings.missing") })
    assertEquals("not_found", code { settings.call("settings.missing", emptyList()) {} })
    assertEquals("not_found", code { settings.call("settings.setInt", listOf("1")) {} })
    assertEquals("not_found", code { settings.call("nope.setInt", listOf(1)) {} })
    assertEquals("not_found", code { settings.get("settings.destroy") })
    assertEquals("native_error", code { settings.call("settings.destroy", emptyList()) {} })
    assertEquals("native_error", code { settings.call("settings.addNavigationListener", listOf(null)) {} })
    assertEquals("native_error", code { settings.call("settings.setFailing", listOf(1)) {} })
    assertEquals("unavailable", code { settings.get("settings.unsupported") })
    assertEquals("native_error", code { settings.get("settings.naN") })
  }

  @Test
  fun toJson() {
    assertEquals("1.5", PlatformSettings.toJson(1.5))
    assertEquals("null", PlatformSettings.toJson(Any()))
    assertEquals("native_error", code { PlatformSettings.toJson(Double.POSITIVE_INFINITY) })
    assertEquals("native_error", code { PlatformSettings.toJson(Float.NaN) })
    assertEquals("native_error", code { PlatformSettings.toJson(listOf(1, Double.NaN)) })
    assertEquals("native_error", code { PlatformSettings.toJson(mapOf("a" to listOf(Float.POSITIVE_INFINITY))) })
    assertEquals("""["a",[1,"b"],null]""", PlatformSettings.toJson(listOf("a", arrayOf(1, "b"), Any())))
    assertEquals("""[["x"]]""", PlatformSettings.toJson(listOf(setOf("x"))))
    assertEquals("\"quoted\\\"\"", PlatformSettings.toJson("quoted\""))
    assertEquals("null", PlatformSettings.toJson(null))
  }

  private class ProfileView {
    var selected = "Default"
    var locked = false
    var writes = 0
    fun getProfile(): String {
      locked = true
      return selected
    }
    fun setProfile(value: String) {
      check(!locked) { "profile was accessed before selection" }
      check(writes == 0) { "profile already selected" }
      selected = value
      writes++
    }
  }

  @Test
  fun selectsTheProfileBeforeReadingItAndDoesNotSetItAgain() {
    var view = ProfileView()
    fun targets() = listOf(Target(ProfileView::class.java, view, null))
    val settings = PlatformSettings { if (it == "webView") targets() else null }
    val props = mapOf("webView" to mapOf("profile" to "account-a"))
    repeat(2) {
      assertEquals(emptyList<Any>(), settings.applyProfile(props) { targets() })
      assertEquals(emptyList<Any>(), settings.apply(props))
      assertEquals("account-a", view.selected)
      assertEquals(1, view.writes)
      assertEquals(false, view.locked)
      view = ProfileView()
    }
  }

  @Test
  fun leavesTheDefaultProfileUntouchedWhenOmitted() {
    val view = ProfileView()
    val targets = listOf(Target(ProfileView::class.java, view, null))
    val settings = PlatformSettings { if (it == "webView") targets else null }
    assertEquals(emptyList<Any>(), settings.applyProfile(null) { error("profile targets were requested") })
    assertEquals(emptyList<Any>(), settings.applyProfile(mapOf("webView" to emptyMap<String, Any?>())) {
      error("profile targets were requested")
    })
    assertEquals(emptyList<Any>(), settings.apply(null))
    assertEquals("Default", view.selected)
    assertEquals(0, view.writes)
    assertEquals(false, view.locked)
  }

  @Test
  fun rejectsANullProfileWithoutReadingOrSelectingIt() {
    val view = ProfileView()
    val targets = listOf(Target(ProfileView::class.java, view, null))
    val settings = PlatformSettings { if (it == "webView") targets else null }
    val props = mapOf("webView" to mapOf("profile" to null))
    val rejected = listOf(PlatformSettings.Rejected("webView.profile", "no public setter takes a null"))
    assertEquals(rejected, settings.applyProfile(props) { error("profile targets were requested") })
    assertEquals(emptyList<Any>(), settings.apply(props))
    assertEquals("Default", view.selected)
    assertEquals(0, view.writes)
    assertEquals(false, view.locked)
    settings.apply(null)
    assertEquals(rejected, settings.apply(props))
    assertEquals("Default", view.selected)
    assertEquals(0, view.writes)
    assertEquals(false, view.locked)
    settings.applyProfile(mapOf("webView" to mapOf("profile" to "account-a"))) { targets }
    assertEquals(rejected, settings.apply(props))
    assertEquals("account-a", view.selected)
    assertEquals(1, view.writes)
    assertEquals(false, view.locked)
  }

  @Test
  fun explainsWhyARemovedProfileCannotBeRestored() {
    val view = ProfileView()
    val targets = listOf(Target(ProfileView::class.java, view, null))
    val settings = PlatformSettings { if (it == "webView") targets else null }
    settings.applyProfile(mapOf("webView" to mapOf("profile" to "account-a"))) { targets }
    val reason = "removed, but a selected profile cannot be changed: it keeps its value until the WebView is recreated"
    assertEquals(listOf(PlatformSettings.Rejected("webView.profile", reason)), settings.apply(null))
  }

  private class Live {
    var flag = false
    var text: String? = "start"
    val writes = mutableListOf<Int>()
    fun setBlind(v: Int) { writes += v }
    var zoom = 100
    fun getLegacyZoom() = zoom
    fun setLegacyZoom(v: Int) { zoom = v }
  }

  private val live = Live()
  private val settings = PlatformSettings { root ->
    if (root == "settings") listOf(Target(Live::class.java, live, null)) else null
  }

  private fun apply(vararg entries: Pair<String, Any?>) =
    settings.apply(mapOf("settings" to mapOf(*entries)))

  @Test
  fun restoresARemovedKey() {
    apply("flag" to true, "text" to "a")
    apply("text" to "b")
    assertEquals(false, live.flag)
    assertEquals("b", live.text)
    assertEquals(emptyList<Any>(), settings.apply(emptyMap()))
    assertEquals("start", live.text)
  }

  @Test
  fun restoresARemovedKeyBeforeItWritesTheNewOnes() {
    apply("legacyZoom" to 150.0)
    apply("zoom" to 200.0)
    assertEquals(200, live.zoom)
  }

  @Test
  fun recapturesAKeyAddedAgain() {
    apply("text" to "a")
    apply()
    live.text = "a hook's"
    apply("text" to "b")
    apply()
    assertEquals("a hook's", live.text)
  }

  @Test
  fun forgetsWhatItCapturedOnANewWebView() {
    apply("text" to "a")
    live.text = "the new WebView's"
    settings.applyProfile(null) { error("profile targets were requested") }
    apply("text" to "a")
    assertEquals("a", live.text)
    apply()
    assertEquals("the new WebView's", live.text)
  }

  @Test
  fun keepsAKeyWithNoGetterAndSaysSo() {
    apply("blind" to 1)
    val reason = "removed, but it has no getter to restore it from: it keeps its value until the WebView is recreated"
    assertEquals(listOf(PlatformSettings.Rejected("settings.blind", reason)), apply())
    assertEquals(listOf(1), live.writes)
  }

  @Test
  fun leavesARejectedKeyAlone() {
    apply("flag" to 1.0)
    live.flag = true
    assertEquals(emptyList<Any>(), apply())
    assertEquals(true, live.flag)
  }
}
