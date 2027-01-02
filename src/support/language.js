/**
 * The try-on window in the store's language.
 *
 * The code keeps its texts in English and passes them through t() where they
 * reach the screen, so errors stay readable in the console. A text that is not
 * listed here, such as the store's own "only 1 left", is shown as it came.
 * test/tryon/language.test.js fails when a new text has no translation.
 */

/** @type {Record<string, Record<string, string>>} */
export const LANGUAGES = {
  fr: {
    'Preparing your try‑on…': 'Préparation de votre essayage…',
    'Starting camera...': 'Démarrage de la caméra…',
    'Bringing your look to life…': 'Vos lunettes arrivent…',
    'One moment…': 'Un instant…',
    'Try again': 'Réessayer',
    'Take photo': 'Prendre une photo',
    'Your photo': 'Votre photo',
    'You wearing the glasses': 'Vous, avec les lunettes',
    'You can also press and hold the photo to save it.': 'Vous pouvez aussi appuyer longuement sur la photo pour l’enregistrer.',
    'Back': 'Retour',
    'Save photo': 'Enregistrer la photo',
    'Save or share': 'Enregistrer ou partager',
    'Look at the camera until the glasses appear, then try again.': 'Regardez la caméra jusqu’à ce que les lunettes apparaissent, puis réessayez.',
    'The photo could not be taken. Please try again.': 'La photo n’a pas pu être prise. Veuillez réessayer.',
    'Add to cart': 'Ajouter au panier',
    'View cart': 'Voir le panier',
    'Added to your cart.': 'Ajouté à votre panier.',
    'Close this window and choose your options first.': 'Fermez cette fenêtre et choisissez d’abord vos options.',
    'This could not be added to your cart. Please try again.': 'L’ajout au panier n’a pas fonctionné. Veuillez réessayer.',
    'Camera access was blocked. Allow camera permission in your browser, then tap “Try again”.': 'L’accès à la caméra est bloqué. Autorisez la caméra dans votre navigateur, puis touchez « Réessayer ».',
    'No usable camera was found. Connect a front-facing camera and tap “Try again”.': 'Aucune caméra utilisable n’a été trouvée. Connectez une caméra frontale, puis touchez « Réessayer ».',
    'Your camera is being used by another app. Close it, then tap “Try again”.': 'Votre caméra est utilisée par une autre application. Fermez-la, puis touchez « Réessayer ».',
    'We could not start your camera. Check your settings and tap “Try again”.': 'Impossible de démarrer votre caméra. Vérifiez vos réglages, puis touchez « Réessayer ».',
    'Your camera isn’t sending a picture. Close other apps that use it, then tap “Try again”.': 'Votre caméra n’envoie pas d’image. Fermez les autres applications qui l’utilisent, puis touchez « Réessayer ».',
    'Your camera stopped. Close other apps that use it, then tap “Try again”.': 'Votre caméra s’est arrêtée. Fermez les autres applications qui l’utilisent, puis touchez « Réessayer ».',
    'The try-on couldn’t start. Please try again.': 'L’essayage n’a pas pu démarrer. Veuillez réessayer.',
    'The try-on couldn’t start on this device. Close other tabs and apps, then try again.': 'L’essayage n’a pas pu démarrer sur cet appareil. Fermez les autres onglets et applications, puis réessayez.',
    'The try-on was interrupted. Please try again.': 'L’essayage a été interrompu. Veuillez réessayer.',
    'The try-on couldn’t finish loading. Check your internet connection, then try again.': 'Le chargement de l’essayage n’a pas abouti. Vérifiez votre connexion Internet, puis réessayez.',
    'We couldn’t load these glasses. Please try again.': 'Impossible de charger ces lunettes. Veuillez réessayer.',
    'Try-on isn’t available for this store right now.': 'L’essayage n’est pas disponible pour cette boutique en ce moment.',
    'Try-on isn’t available for this product right now.': 'L’essayage n’est pas disponible pour ce produit en ce moment.',
    'This device can’t run the try-on.': 'L’essayage ne fonctionne pas sur cet appareil.',
    'This environment cannot run the try-on.': 'L’essayage ne peut pas fonctionner ici.',
    'The try-on needs a secure (HTTPS) connection to use your camera.': 'L’essayage a besoin d’une connexion sécurisée (HTTPS) pour utiliser votre caméra.',
    'Your browser does not support camera access. Try the latest Chrome, Safari, or Edge.': 'Votre navigateur ne permet pas d’utiliser la caméra. Essayez la dernière version de Chrome, Safari ou Edge.',
    'Your browser or device does not support 3D graphics (WebGL) needed for the try-on.': 'Votre navigateur ou votre appareil ne prend pas en charge les graphismes 3D (WebGL) nécessaires à l’essayage.',
  },
  ar: {
    'Preparing your try‑on…': 'جارٍ تجهيز التجربة…',
    'Starting camera...': 'جارٍ تشغيل الكاميرا…',
    'Bringing your look to life…': 'لحظات وتظهر النظارة عليك…',
    'One moment…': 'لحظة من فضلك…',
    'Try again': 'حاول مرة أخرى',
    'Take photo': 'التقط صورة',
    'Your photo': 'صورتك',
    'You wearing the glasses': 'صورتك وأنت ترتدي النظارة',
    'You can also press and hold the photo to save it.': 'يمكنك أيضًا الضغط مطوّلًا على الصورة لحفظها.',
    'Back': 'رجوع',
    'Save photo': 'حفظ الصورة',
    'Save or share': 'حفظ أو مشاركة',
    'Look at the camera until the glasses appear, then try again.': 'انظر إلى الكاميرا حتى تظهر النظارة، ثم حاول مرة أخرى.',
    'The photo could not be taken. Please try again.': 'تعذّر التقاط الصورة. حاول مرة أخرى.',
    'Add to cart': 'أضف إلى السلة',
    'View cart': 'عرض السلة',
    'Added to your cart.': 'تمت الإضافة إلى السلة.',
    'Close this window and choose your options first.': 'أغلق هذه النافذة واختر خيارات المنتج أولًا.',
    'This could not be added to your cart. Please try again.': 'تعذّرت الإضافة إلى السلة. حاول مرة أخرى.',
    'Camera access was blocked. Allow camera permission in your browser, then tap “Try again”.': 'الوصول إلى الكاميرا محظور. اسمح باستخدام الكاميرا في المتصفح، ثم اضغط على «حاول مرة أخرى».',
    'No usable camera was found. Connect a front-facing camera and tap “Try again”.': 'لم نعثر على كاميرا صالحة للاستخدام. وصّل كاميرا أمامية، ثم اضغط على «حاول مرة أخرى».',
    'Your camera is being used by another app. Close it, then tap “Try again”.': 'الكاميرا مستخدمة في تطبيق آخر. أغلقه، ثم اضغط على «حاول مرة أخرى».',
    'We could not start your camera. Check your settings and tap “Try again”.': 'تعذّر تشغيل الكاميرا. راجع الإعدادات، ثم اضغط على «حاول مرة أخرى».',
    'Your camera isn’t sending a picture. Close other apps that use it, then tap “Try again”.': 'لا تصلنا صورة من الكاميرا. أغلق التطبيقات الأخرى التي تستخدمها، ثم اضغط على «حاول مرة أخرى».',
    'Your camera stopped. Close other apps that use it, then tap “Try again”.': 'توقفت الكاميرا. أغلق التطبيقات الأخرى التي تستخدمها، ثم اضغط على «حاول مرة أخرى».',
    'The try-on couldn’t start. Please try again.': 'تعذّر بدء التجربة. حاول مرة أخرى.',
    'The try-on couldn’t start on this device. Close other tabs and apps, then try again.': 'تعذّر بدء التجربة على هذا الجهاز. أغلق علامات التبويب والتطبيقات الأخرى، ثم حاول مرة أخرى.',
    'The try-on was interrupted. Please try again.': 'انقطعت التجربة. حاول مرة أخرى.',
    'The try-on couldn’t finish loading. Check your internet connection, then try again.': 'لم يكتمل تحميل التجربة. تحقق من اتصالك بالإنترنت، ثم حاول مرة أخرى.',
    'We couldn’t load these glasses. Please try again.': 'تعذّر تحميل هذه النظارة. حاول مرة أخرى.',
    'Try-on isn’t available for this store right now.': 'التجربة غير متاحة لهذا المتجر حاليًا.',
    'Try-on isn’t available for this product right now.': 'التجربة غير متاحة لهذا المنتج حاليًا.',
    'This device can’t run the try-on.': 'لا يمكن تشغيل التجربة على هذا الجهاز.',
    'This environment cannot run the try-on.': 'لا يمكن تشغيل التجربة هنا.',
    'The try-on needs a secure (HTTPS) connection to use your camera.': 'تحتاج التجربة إلى اتصال آمن (HTTPS) لاستخدام الكاميرا.',
    'Your browser does not support camera access. Try the latest Chrome, Safari, or Edge.': 'متصفحك لا يدعم استخدام الكاميرا. جرّب أحدث إصدار من Chrome أو Safari أو Edge.',
    'Your browser or device does not support 3D graphics (WebGL) needed for the try-on.': 'متصفحك أو جهازك لا يدعم الرسومات ثلاثية الأبعاد (WebGL) اللازمة للتجربة.',
  },
  bg: {
    'Preparing your try‑on…': 'Подготвяме пробата…',
    'Starting camera...': 'Включваме камерата…',
    'Bringing your look to life…': 'Поставяме очилата…',
    'One moment…': 'Един момент…',
    'Try again': 'Опитай отново',
    'Take photo': 'Направи снимка',
    'Your photo': 'Вашата снимка',
    'You wearing the glasses': 'Вие с очилата',
    'You can also press and hold the photo to save it.': 'Можете също да натиснете и задържите снимката, за да я запазите.',
    'Back': 'Назад',
    'Save photo': 'Запази снимката',
    'Save or share': 'Запази или сподели',
    'Look at the camera until the glasses appear, then try again.': 'Гледайте в камерата, докато се появят очилата, след което опитайте отново.',
    'The photo could not be taken. Please try again.': 'Снимката не можа да бъде направена. Моля, опитайте отново.',
    'Add to cart': 'Добави в количката',
    'View cart': 'Виж количката',
    'Added to your cart.': 'Добавено в количката.',
    'Close this window and choose your options first.': 'Затворете този прозорец и първо изберете опциите на продукта.',
    'This could not be added to your cart. Please try again.': 'Продуктът не можа да бъде добавен в количката. Моля, опитайте отново.',
    'Camera access was blocked. Allow camera permission in your browser, then tap “Try again”.': 'Достъпът до камерата е блокиран. Разрешете камерата в браузъра си и натиснете „Опитай отново“.',
    'No usable camera was found. Connect a front-facing camera and tap “Try again”.': 'Не открихме подходяща камера. Свържете предна камера и натиснете „Опитай отново“.',
    'Your camera is being used by another app. Close it, then tap “Try again”.': 'Камерата се използва от друго приложение. Затворете го и натиснете „Опитай отново“.',
    'We could not start your camera. Check your settings and tap “Try again”.': 'Камерата не можа да се включи. Проверете настройките си и натиснете „Опитай отново“.',
    'Your camera isn’t sending a picture. Close other apps that use it, then tap “Try again”.': 'Камерата не изпраща картина. Затворете другите приложения, които я използват, и натиснете „Опитай отново“.',
    'Your camera stopped. Close other apps that use it, then tap “Try again”.': 'Камерата спря. Затворете другите приложения, които я използват, и натиснете „Опитай отново“.',
    'The try-on couldn’t start. Please try again.': 'Пробата не можа да започне. Моля, опитайте отново.',
    'The try-on couldn’t start on this device. Close other tabs and apps, then try again.': 'Пробата не можа да започне на това устройство. Затворете другите раздели и приложения и опитайте отново.',
    'The try-on was interrupted. Please try again.': 'Пробата беше прекъсната. Моля, опитайте отново.',
    'The try-on couldn’t finish loading. Check your internet connection, then try again.': 'Пробата не можа да се зареди. Проверете интернет връзката си и опитайте отново.',
    'We couldn’t load these glasses. Please try again.': 'Не успяхме да заредим тези очила. Моля, опитайте отново.',
    'Try-on isn’t available for this store right now.': 'В момента пробата не е налична за този магазин.',
    'Try-on isn’t available for this product right now.': 'В момента пробата не е налична за този продукт.',
    'This device can’t run the try-on.': 'Пробата не работи на това устройство.',
    'This environment cannot run the try-on.': 'Пробата не може да работи тук.',
    'The try-on needs a secure (HTTPS) connection to use your camera.': 'Пробата изисква защитена (HTTPS) връзка, за да използва камерата ви.',
    'Your browser does not support camera access. Try the latest Chrome, Safari, or Edge.': 'Браузърът ви не позволява използване на камерата. Опитайте с най-новата версия на Chrome, Safari или Edge.',
    'Your browser or device does not support 3D graphics (WebGL) needed for the try-on.': 'Браузърът или устройството ви не поддържа 3D графиката (WebGL), необходима за пробата.',
  },
}

let current = 'en'

/** @param {string} tag such as "fr" or "fr-CA" */
function known(tag) {
  const code = String(tag).toLowerCase().split(/[-_]/)[0]
  return code === 'en' || Object.hasOwn(LANGUAGES, code) ? code : null
}

/**
 * The store's language when the page names one, even if that leaves English;
 * otherwise the first of the shopper's own languages that there is.
 * @param {string | null | undefined} store
 * @param {readonly string[]} [browser]
 * @returns {string}
 */
export function pickLanguage(store, browser = []) {
  if (store) return known(store) ?? 'en'
  return browser.map(known).find(Boolean) ?? 'en'
}

/** @param {string} text in English @returns {string} */
export function t(text) {
  const words = LANGUAGES[current]
  return words && Object.hasOwn(words, text) ? words[text] : text
}

/**
 * Switches the window to a language, including the texts already on the page.
 * @param {string} code from pickLanguage
 * @param {Document} doc
 */
export function useLanguage(code, doc) {
  current = code
  doc.documentElement.lang = code
  doc.documentElement.dir = code === 'ar' ? 'rtl' : 'ltr'
  for (const el of doc.body.querySelectorAll('*')) {
    const text = el.textContent.trim()
    if (!el.childElementCount && text) el.textContent = t(text)
    for (const name of ['aria-label', 'alt']) {
      if (el.hasAttribute(name)) el.setAttribute(name, t(el.getAttribute(name)))
    }
  }
}
