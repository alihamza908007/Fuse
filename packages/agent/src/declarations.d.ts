declare module "uuid" {
  export function v4(): string;
}
declare module "zod" {
  const z: {
    enum: <T extends string>(values: readonly T[]) => { [K in T]: K };
    object: <T extends Record<string, any>>(
      schema: {
        [K in keyof T]?: { parse: (obj: any) => T[K]; safeParse: (obj: any) => { success: boolean; data?: T[K]; error?: any }; readonly };
      },
    ) => T;
  };
  export default z;
}
