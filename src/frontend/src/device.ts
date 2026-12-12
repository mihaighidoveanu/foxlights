interface NavigatorWithUserAgentData extends Navigator {
  userAgentData?: {
    mobile: boolean;
  };
}

export function isPhoneDevice(): boolean {
  const userAgentData = (navigator as NavigatorWithUserAgentData).userAgentData;
  if (userAgentData) return userAgentData.mobile;

  return /iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile|BlackBerry/i.test(navigator.userAgent);
}
