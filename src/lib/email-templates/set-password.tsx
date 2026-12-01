import * as React from "react";

import { Button, Heading, Text } from "@react-email/components";
import { SystemLayout, systemText } from "./_brand";

interface SetPasswordEmailProps {
  siteName: string;
  confirmationUrl: string;
}

/** The set-password link for an account that has never been confirmed: how a
 *  sign-up is finished. A confirmed account gets the reset email instead. */
export const SetPasswordEmail = ({ siteName, confirmationUrl }: SetPasswordEmailProps) => (
  <SystemLayout preview={`Set your password for ${siteName}`}>
    <Heading style={systemText.h1}>Set your password</Heading>
    <Text style={systemText.text}>
      To finish signing up for {siteName}, click the button below and choose your password. The link
      works once.
    </Text>
    <Button style={systemText.button} href={confirmationUrl}>
      Set Password
    </Button>
    <Text style={systemText.aside}>
      If you didn't sign up, ignore this email. Nobody can sign in with this address unless the link
      is used.
    </Text>
  </SystemLayout>
);

export default SetPasswordEmail;
