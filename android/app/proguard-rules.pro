# OkHttp, Media3 e Coroutines já trazem suas regras (consumer rules).
# Componentes declarados no manifesto são mantidos automaticamente.

# Mantém nomes de classes nos stack traces enviados ao painel (lastError)
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
