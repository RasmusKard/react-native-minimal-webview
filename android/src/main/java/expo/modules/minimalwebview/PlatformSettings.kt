package expo.modules.minimalwebview

import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.lang.reflect.Modifier
import kotlin.math.truncate

internal class PlatformSettings(
  private val hasNavigationListener: () -> Boolean = { true },
  private val targets: (root: String) -> List<Target>?
) {
  private val applied = mutableMapOf<SettingId, Any?>()

  private val originals = mutableMapOf<SettingId, Any?>()

  private var mountedProfile: Any? = UNSEEN
  private var lastProfile: Any? = UNSEEN

  private data class SettingId(val root: String, val key: String) {
    override fun toString() = "$root.$key"
  }

  data class Rejected(val key: String, val reason: String)

  internal class Target(val cls: Class<*>, val receiver: Any?, val firstArgument: Any?)

  fun observeProfile(settings: Map<String, Any?>?): Rejected? {
    val webView = settings?.get("webView") as? Map<*, *>
    val value = if (webView?.containsKey("profile") == true) webView["profile"] else NONE
    if (mountedProfile === UNSEEN) mountedProfile = value
    if (lastProfile == value) return null
    lastProfile = value
    if (value == mountedProfile) return null
    return Rejected(PROFILE.toString(), "the profile is fixed at mount: remount with a different React key to change it")
  }

  fun applyProfile(settings: Map<String, Any?>?, targets: () -> List<Target>): List<Rejected> {
    applied.clear()
    originals.clear()
    if (mountedProfile === UNSEEN) observeProfile(settings)
    val value = mountedProfile
    if (value === NONE) return emptyList()
    // AndroidX getProfile locks the WebView to that profile, so it cannot be read before setProfile.
    val problem = if (value == null) "no public setter takes a null" else set(targets(), PROFILE.key, value)
    return if (problem == null) emptyList() else listOf(Rejected(PROFILE.toString(), problem))
  }

  fun apply(settings: Map<String, Any?>?): List<Rejected> {
    val rejected = restore(removedFrom = settings.orEmpty()).toMutableList()
    for ((rootName, entries) in settings.orEmpty()) {
      val targets = settingsTargets(rootName)
      if (targets == null || entries !is Map<*, *>) {
        rejected += Rejected(rootName, "unknown root: use settings or webView")
        continue
      }
      for ((k, value) in entries) {
        val key = k as? String ?: continue
        val id = SettingId(rootName, key)
        if (id == PROFILE) continue
        if (applied.containsKey(id) && applied[id] == value) continue
        applied[id] = value
        val problem = write(targets, id, value) ?: continue
        rejected += Rejected(id.toString(), problem)
      }
    }
    return rejected
  }

  private fun settingsTargets(rootName: String) =
    // Not targets() first: the other roots are the WebView profile's, which `webView.profile` may not have set yet.
    if (rootName in listOf("settings", "webView")) targets(rootName) else null

  private fun write(targets: List<Target>, id: SettingId, value: Any?): String? {
    refusal(setterOf(id.key), listOf(value))?.let { return it }
    if (id in originals) return set(targets, id.key, value)
    return set(targets, id.key, value) {
      originals[id] = runCatching { read(targets, id.key) }.getOrDefault(NONE)
    }?.also { originals.remove(id) }
  }

  private fun restore(removedFrom: Map<String, Any?>): List<Rejected> {
    val present = removedFrom.flatMap { (rootName, entries) ->
      (entries as? Map<*, *>)?.keys.orEmpty().map { SettingId(rootName, it.toString()) }
    }.toSet()
    return (applied.keys - present).mapNotNull { id ->
      applied.remove(id)
      if (id !in originals) return@mapNotNull null
      val original = originals.remove(id)
      val (rootName, key) = id
      val problem = if (original === NONE) {
        "removed, but it has no getter to restore it from: it keeps its value until the WebView is recreated"
      } else {
        set(targets(rootName).orEmpty(), key, original)?.let { "removed, but restoring it failed: $it" }
      }
      problem?.let { Rejected(id.toString(), it) }
    }
  }

  fun get(path: String): String {
    val (targets, key) = resolve(path)
    val value = read(targets, key)
    if (value === NONE) throw notFound("no public getter for $key")
    return toJson(value)
  }

  fun call(path: String, args: List<Any?>, reply: (() -> String) -> Unit) {
    val (targets, name) = resolve(path)
    if (name in OWNED) throw problem("$name is ${owned(name)}")
    refusal(name, args)?.let { throw PlatformException("unavailable", it) }
    val direct = find(targets, args) { it.name == name }
    if (direct != null) {
      val result = direct()
      return reply { toJson(result) }
    }
    val callback = ValueCallback<Any?> { value -> reply { toJson(value) } }
    val awaiting = find(targets, args + callback) {
      it.name == name && it.parameterTypes.lastOrNull() == ValueCallback::class.java
    } ?: throw notFound("no public method $path takes these arguments")
    awaiting()
  }

  private fun resolve(path: String): Pair<List<Target>, String> {
    val parts = path.split('.', limit = 2)
    if (parts.size != 2) throw notFound("use root.key")
    return (targets(parts[0]) ?: throw notFound("unknown root: use settings, webView, cookieManager or webStorage")) to parts[1]
  }

  private fun refusal(method: String, args: List<Any?>) =
    if (method == "setBackForwardCacheEnabled" && args == listOf(true) && !hasNavigationListener()) {
      "not supported by this WebView: below Android System WebView 146 a page restored from the cache reports no load end"
    } else {
      null
    }

  internal companion object {
    private val UNSEEN = Any()
    private val NONE = Any()
    private val PROFILE = SettingId("webView", "profile")

    private fun setterOf(key: String) = "set" + key.replaceFirstChar { it.uppercaseChar() }

    fun targets(webView: WebView, root: String): List<Target>? = when (root) {
      "settings" -> listOf(
        Target(WebSettings::class.java, webView.settings, null),
        Target(WebSettingsCompat::class.java, null, webView.settings)
      )
      "webView" -> listOf(
        Target(WebView::class.java, webView, null),
        Target(WebViewCompat::class.java, null, webView),
        // Any instance: its (webView, …) methods set the WebView's own settings.
        Target(CookieManager::class.java, CookieManager.getInstance(), webView)
      )
      "cookieManager" -> listOf(Target(CookieManager::class.java, profileOf(webView)?.cookieManager ?: CookieManager.getInstance(), null))
      "webStorage" -> listOf(Target(WebStorage::class.java, profileOf(webView)?.webStorage ?: WebStorage.getInstance(), null))
      else -> null
    }

    val OWNED = setOf(
      "setWebViewClient", "setWebChromeClient", "setDownloadListener", "addJavascriptInterface",
      "removeJavascriptInterface", "addWebMessageListener", "removeWebMessageListener", "addDocumentStartJavaScript",
      "destroy", "removeAllViews", "pauseTimers", "resumeTimers", "loadUrl", "loadData", "loadDataWithBaseURL",
      "postUrl", "reload", "goBack", "goForward", "goBackOrForward", "stopLoading", "evaluateJavascript",
      "setWebContentsDebuggingEnabled", "setOnTouchListener", "setOnScrollChangeListener", "addNavigationListener"
    )

    private fun find(targets: List<Target>, values: List<Any?>, accepts: (Method) -> Boolean): (() -> Any?)? {
      for (target in targets) {
        for (method in target.cls.methods) {
          if (!accepts(method)) continue
          val args = arguments(method, target, values) ?: continue
          return { invoke(method, target, args) }
        }
      }
      return null
    }

    private fun owned(name: String) =
      if (name == "setWebContentsDebuggingEnabled") {
        "owned by the core: use AndroidWebView.setWebContentsDebuggingEnabled"
      } else {
        "owned by the core"
      }

    private fun set(targets: List<Target>, key: String, value: Any?, before: () -> Unit = {}): String? {
      if (key.isEmpty() || key.startsWith("_")) return "not a public setter"
      val setter = setterOf(key)
      if (setter in OWNED) return owned(setter)
      val apply = find(targets, listOf(value)) { it.name == setter } ?: return when {
        targets.none { t -> t.cls.methods.any { it.name == setter } } -> "no public setter"
        else -> "no public setter takes a ${value?.javaClass?.simpleName ?: "null"}"
      }
      return try {
        before()
        apply()
        null
      } catch (e: PlatformException) {
        e.message
      } catch (e: IllegalArgumentException) {
        e.message
      }
    }

    private fun read(targets: List<Target>, key: String): Any? {
      val capital = key.replaceFirstChar { it.uppercaseChar() }
      val getter = find(targets, emptyList()) {
        it.name == "get$capital" || it.name == "is$capital" || (it.name == key && it.returnType != Void.TYPE)
      } ?: return NONE
      return getter()
    }

    private fun arguments(method: Method, target: Target, values: List<Any?>): Array<Any?>? {
      if (target.receiver == null && !Modifier.isStatic(method.modifiers)) return null
      val types = method.parameterTypes
      val leading = if (target.firstArgument != null) listOf(target.firstArgument) else emptyList()
      if (types.size != leading.size + values.size) return null
      if (leading.isNotEmpty() && !types[0].isInstance(target.firstArgument)) return null
      val args = arrayOfNulls<Any?>(types.size)
      leading.forEachIndexed { i, value -> args[i] = value }
      values.forEachIndexed { i, value ->
        val coerced = coerce(value, types[leading.size + i])
        if (coerced === NONE) return null
        args[leading.size + i] = coerced
      }
      return args
    }

    // JS numbers arrive as Double.
    private fun coerce(value: Any?, type: Class<*>): Any? {
      if (value == null) return if (type.isPrimitive) NONE else null
      return when (type.kotlin.javaObjectType) {
        Boolean::class.javaObjectType -> value as? Boolean
        Int::class.javaObjectType -> (value as? Number)?.let(::intOf)
        Long::class.javaObjectType -> (value as? Number)?.toLong()
        Float::class.javaObjectType -> (value as? Number)?.toFloat()
        Double::class.javaObjectType -> (value as? Number)?.toDouble()
        String::class.java, CharSequence::class.java -> value as? String
        else -> if (value !is Boolean && type.isInstance(value)) value else null
      } ?: NONE
    }

    // JS writes an ARGB color as `0xFF000000`, which Java's `(int) 0xFF000000L` wraps to `-16777216`. Kotlin's
    // `Double.toInt()` would clamp it to `Int.MAX_VALUE`.
    private fun intOf(number: Number): Int? {
      val whole = truncate(number.toDouble())
      return if (whole >= Int.MIN_VALUE && whole <= UInt.MAX_VALUE.toDouble()) whole.toLong().toInt() else null
    }

    // androidx.webkit throws UnsupportedOperationException for a feature this WebView lacks.
    private fun invoke(method: Method, target: Target, args: Array<Any?>): Any? = try {
      method.invoke(target.receiver, *args)
    } catch (e: InvocationTargetException) {
      val cause = e.cause ?: e
      throw if (cause is UnsupportedOperationException) {
        PlatformException("unavailable", "not supported by this WebView")
      } else {
        problem("failed: $cause")
      }
    } catch (e: IllegalAccessException) {
      throw problem("not accessible: ${e.message}")
    }

    private fun problem(reason: String) = PlatformException("native_error", reason)

    private fun notFound(reason: String) = PlatformException("not_found", reason)

    fun toJson(value: Any?): String = jsonable(value).let { if (it is String) JSONObject.quote(it) else it.toString() }

    // Checked here at every depth: Android's org.json turns a nested non-finite number into a null toString().
    private fun jsonable(value: Any?): Any = when (value) {
      is Double, is Float -> if ((value as Number).toDouble().isFinite()) value else throw problem("$value is not JSON")
      is Boolean, is Number, is String -> value
      is Map<*, *> -> JSONObject(value.mapKeys { it.key.toString() }.mapValues { jsonable(it.value) })
      is Collection<*> -> JSONArray(value.map(::jsonable))
      is Array<*> -> JSONArray(value.map(::jsonable))
      else -> JSONObject.NULL
    }
  }
}

internal class PlatformException(val code: String, message: String) : RuntimeException(message)
