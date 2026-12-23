# LiteRT (TensorFlow Lite) reaches some of its classes from native code.
-keep class org.tensorflow.lite.** { *; }
-dontwarn org.tensorflow.lite.**
# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-keepclassmembers @kotlinx.serialization.Serializable class ** {
  *** Companion;
  kotlinx.serialization.KSerializer serializer(...);
}
