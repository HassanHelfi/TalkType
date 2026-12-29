# TalkType

افزونهٔ Chrome برای دیکتهٔ فارسی، انگلیسی و عربی. بعد از دانلود مدل زبان، گفتار روی دستگاه پردازش می‌شود. در فیلدهای متنی وب، متن هنگام صحبت ظاهر می‌شود.

## نصب

1. در GitHub روی **Code → Download ZIP** بزن و فایل را باز کن.
2. در Chrome به `chrome://extensions` برو، **Developer mode** را روشن کن و **Load unpacked** را بزن.
3. پوشه‌ای را که `manifest.json` داخل آن است انتخاب کن.
4. از آیکن **TalkType**، مدل زبان موردنیاز را دانلود کن، دیکته را روشن کن و مجوزهای اولیه را تأیید کن. اگر چند زبان روشن باشند، زبان دیکته را انتخاب کن.

## استفاده

- داخل کادر متن، **Option راست** روی مک یا **Control راست** روی ویندوز و لینوکس را نگه دار و صحبت کن. برای پایان، کلید را رها کن.
- برای ضبط پیوسته، روی آیکن کنار فیلد کلیک کن. برای توقف دوباره کلیک کن. در این حالت میکروفون تا زمان توقف روشن می‌ماند.
- در **Google Docs** و **Sheets**، متن در پنل TalkType نمایش داده می‌شود. اگر درج آزمایشی انجام نشد، **کپی** را بزن و متن را در سند یا سلول بچسبان.

Chrome 119 یا جدیدتر لازم است. اینترنت برای دانلود اولیهٔ مدل لازم است. افزونه برای تشخیص گفتار صدا را به سرور نمی‌فرستد.

[راهنمای کامل فارسی](README-fa.md) · [موتور TinyASR](https://github.com/dkaraush/tinyasr)

## TinyASR

فایل `assets/tinyasr.wasm` از TinyASR است. [سورس همین نسخه](https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0) · [دستور ساخت WASM](https://github.com/dkaraush/tinyasr/blob/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/web/build.sh) · [مجوز GPLv3](third_party/TinyASR-LICENSE) · [اجازهٔ اضافی توزیع](third_party/TinyASR-LICENSE-EXCEPTION.md)
