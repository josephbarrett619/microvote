import { Passkey } from "react-native-passkey";
import type { AuthenticationOptions, RegistrationOptions } from "./api";

/** Requires a dev build / release build: the native module isn't in Expo Go. */
export function passkeysSupported(): boolean {
  try {
    return Passkey.isSupported();
  } catch {
    return false;
  }
}

/** Returns a RegistrationResponseJSON for POST /auth/register/verify. */
export async function createPasskey(options: RegistrationOptions) {
  const r = await Passkey.create({
    challenge: options.challenge,
    rp: { id: options.rp.id ?? "", name: options.rp.name },
    user: options.user,
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout,
    excludeCredentials: options.excludeCredentials as any,
    authenticatorSelection: options.authenticatorSelection,
    attestation: options.attestation,
  });
  return {
    id: r.id,
    rawId: r.rawId,
    type: "public-key" as const,
    authenticatorAttachment: r.authenticatorAttachment,
    clientExtensionResults: {},
    response: {
      clientDataJSON: r.response.clientDataJSON,
      attestationObject: r.response.attestationObject,
      transports: r.response.transports,
    },
  };
}

/** Returns an AuthenticationResponseJSON for POST /auth/login/verify. */
export async function getPasskey(options: AuthenticationOptions) {
  const r = await Passkey.get({
    challenge: options.challenge,
    rpId: options.rpId ?? "",
    timeout: options.timeout,
    allowCredentials: options.allowCredentials as any,
    userVerification: options.userVerification,
  });
  return {
    id: r.id,
    rawId: r.rawId ?? r.id,
    type: "public-key" as const,
    authenticatorAttachment: r.authenticatorAttachment,
    clientExtensionResults: {},
    response: {
      authenticatorData: r.response.authenticatorData,
      clientDataJSON: r.response.clientDataJSON,
      signature: r.response.signature,
      userHandle: r.response.userHandle,
    },
  };
}
