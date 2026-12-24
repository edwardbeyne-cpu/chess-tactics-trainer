/** The one function the app uses. */
declare module "qrcode" {
  export function create(
    text: string,
    options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" }
  ): { modules: { size: number; data: ArrayLike<number> } };
}
