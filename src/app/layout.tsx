import type { Metadata, Viewport } from "next";
import { UploadQueueProvider } from "@/components/UploadQueueSection";

import "./globals.css";

export const metadata: Metadata = {
  title: "VoxNote",
  description:
    "Enregistrez une note vocale, obtenez le texte, copiez-le ou partagez-le.",
  applicationName: "VoxNote",
  appleWebApp: {
    capable: true,
    title: "VoxNote",
    // "default" : une barre translucide à texte blanc serait illisible en clair.
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0b1120",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr" className="h-full">
      <body className="flex min-h-full flex-col antialiased">
        <UploadQueueProvider>{children}</UploadQueueProvider>
      </body>
    </html>
  );
}
