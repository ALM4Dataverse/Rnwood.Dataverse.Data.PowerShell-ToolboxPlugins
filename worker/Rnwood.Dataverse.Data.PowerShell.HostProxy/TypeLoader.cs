using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

namespace MarkMpn.Sql4Cds.LanguageServer.Pptb
{
    /// <summary>
    /// The SDK assembly contains a few WCF/remoting-only types that cannot be loaded on .NET.
    /// Reflection over the whole assembly must tolerate those so metadata types still work.
    /// </summary>
    internal static class TypeLoader
    {
        public static IEnumerable<Type> GetLoadableTypes(Assembly assembly)
        {
            try
            {
                return assembly.GetTypes();
            }
            catch (ReflectionTypeLoadException ex)
            {
                return ex.Types.Where(type => type != null)!;
            }
        }
    }
}
