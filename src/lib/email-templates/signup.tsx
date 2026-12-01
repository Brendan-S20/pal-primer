import * as React from "react";

import { Button, Heading, Link, Text } from "@react-email/components";
import { SystemLayout, systemText } from "./_brand";

interface SignupEmailProps {
  siteName: string;
  siteUrl: string;
  recipient: string;
  /** A link with no token in it (lib/auth-email-links.ts finishSignupUrl). */
  confirmationUrl: string;
}

export const SignupEmail = ({
  siteName,
  siteUrl,
  recipient,
  confirmationUrl,
}: SignupEmailProps) => (
  <SystemLayout preview={`Finish signing up for ${siteName}`}>
    <Heading style={systemText.h1}>Finish signing up</Heading>
    <Text style={systemText.text}>
      An account for{" "}
      <Link href={`mailto:${recipient}`} style={systemText.link}>
        {recipient}
      </Link>{" "}
      is waiting at{" "}
      <Link href={siteUrl} style={systemText.link}>
        <strong>{siteName}</strong>
      </Link>
      .
    </Text>
    <Text style={systemText.text}>
      To finish, press the button below and send yourself a link to set your password.
    </Text>
    <Button style={systemText.button} href={confirmationUrl}>
      Finish signing up
    </Button>
    <Text style={systemText.aside}>
      If you didn't create an account, you can safely ignore this email.
    </Text>
  </SystemLayout>
);

export default SignupEmail;
